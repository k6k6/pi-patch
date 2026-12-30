// Test sync safety only in disposable Git repositories; never move the real checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const syncSource = readFileSync(new URL("./sync.sh", import.meta.url), "utf8");

function run(cwd, command, args) {
	return spawnSync(command, args, {
		cwd,
		encoding: "utf8",
		timeout: 30_000,
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Personal sync test",
			GIT_AUTHOR_EMAIL: "test@example.invalid",
			GIT_COMMITTER_NAME: "Personal sync test",
			GIT_COMMITTER_EMAIL: "test@example.invalid",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_TERMINAL_PROMPT: "0",
		},
	});
}

function git(cwd, ...args) {
	const result = run(cwd, "git", args);
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	return result.stdout.trim();
}

function write(cwd, path, content) {
	const file = join(cwd, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

function commit(cwd, paths, message) {
	git(cwd, "add", "--", ...paths);
	git(cwd, "commit", "--quiet", "-m", message);
}

function fixture(t) {
	const directory = mkdtempSync(join(tmpdir(), "pi-personal-sync-test-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const origin = join(directory, "origin.git");
	const local = join(directory, "local");
	const upstream = join(directory, "upstream");
	mkdirSync(local);
	git(directory, "init", "--bare", "--quiet", origin);
	git(local, "init", "--quiet", "--initial-branch=main");
	write(local, "packages/demo/source.ts", 'export const value = "base";\n');
	commit(local, ["packages/demo/source.ts"], "upstream base");
	git(local, "remote", "add", "origin", origin);
	git(local, "push", "--quiet", "--set-upstream", "origin", "main");
	git(directory, "clone", "--quiet", "--branch", "main", origin, upstream);
	git(local, "switch", "--quiet", "--create", "personal/main");
	write(local, "personal/sync.sh", syncSource);
	write(local, "packages/demo/source.ts", 'export const value = "personal";\n');
	commit(local, ["personal/sync.sh", "packages/demo/source.ts"], "personal patch");
	return {
		directory,
		local,
		upstream,
		head: git(local, "rev-parse", "HEAD"),
		main: git(local, "rev-parse", "main"),
		sync: () => run(local, "bash", ["personal/sync.sh"]),
		advance(path, content) {
			write(upstream, path, content);
			commit(upstream, [path], "upstream change");
			git(upstream, "push", "--quiet", "origin", "main");
			return git(upstream, "rev-parse", "HEAD");
		},
	};
}

for (const dirty of ["tracked", "untracked"]) {
	test(`refuses a ${dirty} dirty working tree before fetching`, (t) => {
		const f = fixture(t);
		f.advance("upstream.txt", "incoming\n");
		write(f.local, dirty === "tracked" ? "packages/demo/source.ts" : "untracked.txt", "dirty\n");
		const result = f.sync();
		assert.equal(result.status, 1);
		assert.match(result.stderr, /Working tree is dirty/);
		assert.equal(git(f.local, "rev-parse", "origin/main"), f.main);
		assert.equal(git(f.local, "rev-parse", "HEAD"), f.head);
	});
}

test("refuses to run on the upstream reference branch", (t) => {
	const f = fixture(t);
	git(f.local, "switch", "--quiet", "main");
	write(f.local, "personal/sync.sh", syncSource);
	const result = f.sync();
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Run this script on personal\/main/);
	assert.equal(git(f.local, "rev-parse", "HEAD"), f.main);
});

test("a synchronized branch leaves commit identities unchanged", (t) => {
	const f = fixture(t);
	const result = f.sync();
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Already synchronized/);
	assert.equal(git(f.local, "rev-parse", "HEAD"), f.head);
	assert.equal(git(f.local, "rev-parse", "main"), f.main);
	assert.equal(git(f.local, "status", "--porcelain"), "");
});

test("prepares a clean merge and fast-forwards main without committing", (t) => {
	const f = fixture(t);
	const incoming = f.advance("upstream.txt", "incoming\n");
	const result = f.sync();
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Merge prepared, not committed/);
	assert.equal(git(f.local, "rev-parse", "HEAD"), f.head);
	assert.equal(git(f.local, "rev-parse", "MERGE_HEAD"), incoming);
	assert.equal(git(f.local, "rev-parse", "main"), incoming);
	assert.equal(git(f.local, "diff", "--cached", "--name-only"), "upstream.txt");
});

test("reports overlapping files and stops with conflicts intact", (t) => {
	const f = fixture(t);
	const incoming = f.advance("packages/demo/source.ts", 'export const value = "upstream";\n');
	const result = f.sync();
	assert.equal(result.status, 1);
	assert.match(result.stdout, /Overlapping paths:\npackages\/demo\/source\.ts/);
	assert.match(result.stderr, /resolve conflicts manually/);
	assert.equal(git(f.local, "rev-parse", "HEAD"), f.head);
	assert.equal(git(f.local, "rev-parse", "MERGE_HEAD"), incoming);
	assert.equal(git(f.local, "diff", "--name-only", "--diff-filter=U"), "packages/demo/source.ts");
});

test("refuses to overwrite personal commits on main", (t) => {
	const f = fixture(t);
	git(f.local, "update-ref", "refs/heads/main", f.head);
	const result = f.sync();
	assert.equal(result.status, 1);
	assert.match(result.stderr, /main has non-upstream commits/);
	assert.equal(git(f.local, "rev-parse", "main"), f.head);
	assert.equal(git(f.local, "rev-parse", "HEAD"), f.head);
});

test("refuses to move main while another worktree uses it", (t) => {
	const f = fixture(t);
	f.advance("upstream.txt", "incoming\n");
	git(f.local, "worktree", "add", "--quiet", join(f.directory, "main-worktree"), "main");
	const result = f.sync();
	assert.equal(result.status, 1);
	assert.match(result.stderr, /main is checked out in another worktree/);
	assert.equal(git(f.local, "rev-parse", "main"), f.main);
	assert.equal(git(f.local, "rev-parse", "HEAD"), f.head);
});
