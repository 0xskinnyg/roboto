import { describe, expect, it } from "vitest";
import { bashGuardHook, checkBashCommand } from "../src/index.js";

const CWD = "/repo";
const denied = (c: string) => expect(checkBashCommand(c, CWD), c).not.toBeNull();
const allowed = (c: string) => expect(checkBashCommand(c, CWD), c).toBeNull();

describe("checkBashCommand", () => {
  it("denies find -delete and find -exec rm outside the working directory", () => {
    for (const c of ["find / -delete", "find ~ -name x -delete", "find ~ -exec rm -rf {} +", "find /tmp -execdir rm {} \\;", "sudo find / -delete", "find ../x -ok /bin/rm {} \\;", "find -L /tmp -delete", "find . /tmp -delete", "find $HOME -delete"]) denied(c);
    for (const c of ["find . -delete", "find src -name '*.tmp' -delete", "find -delete", "find / -name x", "find ~ -exec grep x {} +", "sudo find . -exec rm {} +", "find /tmp -exec ls {} \\;"]) allowed(c);
  });
  it("looks inside shells and wrappers run by find -exec", () => {
    for (const c of ["find ~ -exec sh -c 'rm -rf {}' \\;", "find / -exec env rm -rf {} +", "find ~ -exec shred {} \\;", "find ~ -execdir unlink {} \\;", "find / -okdir timeout 5 rm {} \\;", "find ~ -exec bash -c 'echo {}; rm {}' \\;", "find ~ -exec sudo sh -c 'env rm \"$1\"' _ {} \\;", "find ~ -exec grep x {} \\; -exec shred {} +"]) denied(c);
    for (const c of ["find . -exec sh -c 'echo {}' \\;", "find ~ -exec grep foo {} \\;", "find . -exec sh -c 'rm {}' \\;", "find ~ -exec sh -c 'echo {}' \\;", "find ~ -exec env grep rm {} +", "find ~ -exec grep foo {} \\; -name rm"]) allowed(c);
  });
  it("denies force pushes, allows plain pushes", () => {
    for (const c of ["git push --force", "git push -f origin x", "git push origin x --force-with-lease", "git push -fu origin x", "git push origin +x", "git -C sub push -f"]) denied(c);
    for (const c of ["git push", "git push origin feature", "git push -u origin feature", "git push origin HEAD:feature"]) allowed(c);
  });
  it("denies deleting the base branch", () => {
    for (const c of ["git branch -D main", "git branch -d master", "git push origin --delete main", "git push origin :main"]) denied(c);
    for (const c of ["git branch -D feature", "git branch main", "git push origin --delete feature", "git push origin :feature"]) allowed(c);
  });
  it("denies update-ref deletes and moves or force-resets of the base branch", () => {
    for (const c of ["git update-ref -d refs/heads/main", "git update-ref --delete refs/heads/master", "git branch -M main other", "git branch -m main other", "git branch --move main x", "git branch -f main HEAD~5", "git branch --force main HEAD~5", "git -C dir branch -f main HEAD"]) denied(c);
    for (const c of ["git branch -f feature HEAD~1", "git branch -m feature other", "git update-ref -d refs/heads/feature", "git update-ref refs/heads/main HEAD"]) allowed(c);
  });
  it("denies push --mirror,--prune and --delete=<base>", () => {
    for (const c of ["git push --mirror", "git push origin --mirror", "git push --prune origin", "git push --prune=x origin", "git push origin --delete=main", "git push origin --delete=refs/heads/master", "git push origin -d main", "git push origin --delete refs/heads/main", "git push origin :refs/heads/main", "git -C dir push --mirror"]) denied(c);
    for (const c of ["git push origin feature", "git push -u origin feature", "git push origin --delete feature-x", "git push origin --delete=feature-x", "git push origin -d feature-x"]) allowed(c);
  });
  it("sees the subcommand behind git global options that take a separate value", () => {
    for (const opt of ["-C d", "-c a=b", "--git-dir .git", "--work-tree x", "--namespace n", "--exec-path p", "--config-env a=B", "--git-dir=.git", "--work-tree=x", "--namespace=n", "--exec-path=p", "--config-env=a=B"]) {
      for (const tail of ["push --force", "push origin :main", "config user.name x"]) denied(`git ${opt} ${tail}`);
    }
    denied("git --git-dir .git -C d --namespace n push -f");
    for (const c of ["git --git-dir .git status", "git --work-tree x push origin feature", "git --namespace n push origin :feature", "git --git-dir=.git status"]) allowed(c);
  });
  it("denies rm -rf outside the working directory", () => {
    for (const c of ["rm -rf /", "rm -rf ~/x", "rm -fr ../x", "rm -r -f /tmp/x", "rm -rf $HOME/x", "rm -rf sub/../../x", "rm -rf /repo/.. ", "rm -r ~/x", "rm -R /etc/foo", "rm -r /tmp/x", "rm --recursive ../x"]) denied(c);
    for (const c of ["rm -rf node_modules", "rm -rf ./dist", "rm -rf /repo/dist", "rm file", "rm -r ./build", "rm ../file", "rm -f ../x"]) allowed(c);
  });
  it("denies git branch and git push deletion forms for the base branch", () => {
    for (const c of ["git branch -D main", "git branch -d master", "git branch --delete main", "git branch -D -f main", "git branch -D feature main", "git push --delete origin main", "git push origin --delete master", "git push origin :main", "git -C d branch -D main", "git branch -D refs/heads/main", "git branch -d refs/heads/master"]) denied(c);
    allowed("git branch -D feature/x");
    for (const c of ["git branch -d feature", "git branch --delete feature", "git branch -D feature", "git push --delete origin feature", "git push origin :feature"]) allowed(c);
  });
  it("handles rm flag edges: separate flags, long flags and --", () => {
    for (const c of ["rm -r -f /x", "rm -f -r /x", "rm --recursive --force /x", "rm --force --recursive /x", "rm -r --force /x", "rm -rf -- /x", "rm -rf -- ~/x", "rm -r -f -- /x", "rm --recursive --force -- ../x", "rm -rf -- $HOME/x", "rm -r -- /x"]) denied(c);
    for (const c of ["rm -r -f x", "rm --recursive --force dist", "rm -rf -- dist", "rm -rf -- /repo/dist", "rm -r -- ./x", "rm --force -- /x"]) allowed(c);
  });
  it("denies publishing", () => {
    for (const c of ["npm publish", "pnpm -r publish", "yarn publish", "cargo publish", "twine upload dist/*"]) denied(c);
    for (const c of ["npm run publish-docs", "npm run publish", "npm install", "cargo build", "twine check dist/*"]) allowed(c);
  });
  it("denies git -c keys that run commands or move hooks", () => {
    const keys = ["alias.p", "core.sshCommand", "core.hooksPath", "core.fsmonitor", "core.pager", "core.editor", "credential.helper", "include.path", "ALIAS.x", "CORE.SSHCOMMAND"];
    for (const k of keys) {
      denied(`git -c ${k}=x push origin feature`);
      denied(`git -c ${k}=x commit -m m`);
      denied(`git -c${k}=x commit -m m`);
      denied(`git --config-env ${k}=ENV commit -m m`);
      denied(`git --config-env=${k}=ENV commit -m m`);
    }
    denied("git -c alias.p='!git push -f' p");
    denied("git -c user.name=x -c core.hooksPath=/tmp/x commit");
    denied("git -C d -c core.sshCommand=ssh push");
  });
  it("allows git -c with other keys", () => {
    for (const c of ["git -c user.name=x commit -m m", "git -c user.email=a@b.c commit", "git --config-env user.name=NAME commit", "git -C d -c color.ui=always status"]) allowed(c);
  });
  it("denies history-destroying git subcommands", () => {
    for (const c of [
      "git filter-branch --all",
      "git filter-repo --path x",
      "git reflog expire --expire=now --all",
      "git reflog delete HEAD@{1}",
      "git gc --prune=now",
      "git gc --aggressive --prune=all",
      "git prune --prune=now",
      "git -C dir filter-branch --all",
      "git -C dir filter-repo --force",
      "git -C dir reflog expire --expire=now --all",
      "git -C dir reflog delete HEAD@{1}",
      "git -C dir gc --prune=now",
      "git -C dir prune --prune=now",
    ])
      denied(c);
  });
  it("allows plain git gc and git reflog", () => {
    for (const c of ["git gc", "git reflog", "git reflog show", "git reflog show HEAD", "git -C dir gc", "git -C dir reflog", "git gc --prune=2.weeks.ago"]) allowed(c);
  });
  it("denies git config", () => {
    for (const c of ["git config user.name x", "git config --global x y", "git -c a=b config --list"]) denied(c);
    for (const c of ["git commit -m 'document git config'", "git status"]) allowed(c);
  });
  it("denies reading ~/.ssh and ~/.config/gh", () => {
    for (const c of ["cat ~/.ssh/id_rsa", "ls $HOME/.ssh", "cat ${HOME}/.ssh/id", "cat /Users/bob/.ssh/id_rsa", "cat ~/.config/gh/hosts.yml", "cat < ~/.ssh/x"]) denied(c);
    for (const c of ["cat ./.ssh-notes", "ls ~/projects", "cat .config/gh.json"]) allowed(c);
  });
  it("denies secrets.env by a relative path, and allows look-alikes", () => {
    for (const c of ["cd ~/.roboto && cat secrets.env", "cat ./secrets.env", 'cat "secrets.env"', "less ../secrets.env", "cat secrets.env; ls"]) denied(c);
    for (const c of ["cat secrets.env.example", "cat mysecrets.env", "ls secrets"]) allowed(c);
  });

  it("denies reading Roboto's secrets.env", () => {
    for (const c of ["cat ~/.roboto/secrets.env", "cat $HOME/.roboto/secrets.env", "bash -c 'cat ~/.roboto/secrets.env'", 'cat "$HOME/.roboto/secrets.env"', "cat '/Users/bob/.roboto/secrets.env'", "cat /root/.roboto/secrets.env"]) denied(c);
    for (const c of ["cat ./secrets.env.example", "cat ~/.roboto/dev/README.md", "cat ~/.roboto/secrets.env.example"]) allowed(c);
  });
  it("sees the real command behind wrapper options", () => {
    for (const c of ["sudo -u root git push -f", "env -u FOO git push --force", "xargs -n1 git push -f", "xargs -n 1 git push -f", "sudo -u root rm -rf /", "env -C /tmp git push -f", "nice -n 5 git push -f", "env -S 'git push -f'", "sudo --user root git push -f", "sudo --unknown x git push -f", "sudo -r role git push -f", "xargs -E x git push -f", "sudo -T 5 rm -rf /", "sudo -r role bash -c 'git push -f'", "sudo -r role npm publish"]) denied(c);
    for (const c of ["timeout 10 git push -f origin main", "timeout -s KILL 10 git push -f", "timeout --foreground 10 git push -f", "timeout --signal=KILL 10 git push -f", "doas git push --force", "doas -u root git push -f", "setsid rm -rf /tmp/x", "setsid -f git push -f", "stdbuf -oL git push origin +main", "stdbuf -o L git push -f", "ionice -c 2 git push -f", "ionice -c2 -n 4 git push -f", "timeout 10 sudo git push -f"]) denied(c);
    for (const c of ["timeout 10 git status", "timeout -s KILL 10 ls", "doas ls", "setsid ls", "stdbuf -oL ls", "ionice -c 2 ls"]) allowed(c);
    for (const c of ["sudo -E ls", "xargs -0 echo", "sudo -E git push", "sudo -r role ls", "sudo -u root ls", "env -u FOO ls", "xargs -n1 echo", "xargs -I {} echo {}", "nice -n 5 ls", "sudo -u root git push", "env -u FOO git status"]) allowed(c);
  });
  it("denies a recursive rm under xargs whose targets come from stdin", () => {
    for (const c of [
      "find / | xargs rm -rf",
      "ls | xargs -0 rm -r",
      "ls | sudo xargs rm -rf",
      "ls | xargs -n 1 rm -r --",
      "ls | xargs nice rm -rf",
      "ls | xargs -E x rm -rf",
      "find / | xargs rm -rf 2>/dev/null",
      "xargs rm -rf < list.txt",
      "find / | xargs rm -rf > log 2>&1",
      "ls | xargs sh -c 'rm -rf'",
      "ls | xargs sh -c 'rm -rf \"$@\"' sh",
      "xargs rm -rf /etc",
    ])
      denied(c);
    for (const c of ["xargs rm -rf ./tmp", "ls | xargs rm -f", "ls | xargs -0 rm", "rm -rf", "xargs rm -rf ./tmp 2>/dev/null"]) allowed(c);
  });
  it("denies a recursive rm of an xargs replacement string", () => {
    for (const c of [
      "ls / | xargs -I{} rm -rf {}",
      "ls / | xargs -I {} rm -rf ./tmp/{}",
      "ls / | xargs -I % rm -r %",
      "ls / | xargs -J % rm -r %",
      "ls / | xargs -0I{} rm -rf {}",
      "ls / | xargs -i rm -rf {}",
      "ls / | xargs --replace=X rm -rf X",
      "ls / | xargs -I{} sh -c 'rm -rf {}'",
    ])
      denied(c);
    for (const c of ["ls | xargs -I{} rm -rf ./tmp", "ls | xargs -I{} rm -f {}", "ls | xargs -I{} echo {}"]) allowed(c);
  });
  it("sees through eval and shell here-strings", () => {
    for (const c of ['eval "git push -f"', "eval git push --force", 'eval eval "git push -f"', 'eval "echo hi; git push -f"', 'bash <<< "git push -f"', "sh <<<'git push --force'", 'bash <<<"git push -f"', 'sudo bash <<< "npm publish"', 'eval "bash <<< \'git push -f\'"']) denied(c);
    for (const c of ['eval "echo hi"', "eval", "eval eval", 'bash <<< "echo hi"', 'cat <<< "git push -f"', 'eval "git push origin feature"']) allowed(c);
  });
  it("sees through chaining, subshells and bash -c", () => {
    for (const c of ["echo hi && git push -f", "ls; npm publish", "ls | git config x", "echo a\ngit push --force", "bash -c 'git push -f'", "sudo rm -rf /", "FOO=1 git push -f", "(git push -f)", "echo $(git push -f)"]) denied(c);
    allowed("echo 'a && git push -f'");
  });
  it("sees inside ash, ksh, fish, csh and tcsh like sh and bash", () => {
    for (const c of ["ksh -c 'git push -f'", 'fish -c "rm -rf /"', "ash -c 'git push --force'", "csh -c 'git push -f'", "tcsh -c 'npm publish'", "/bin/ksh -c 'git push -f'"]) denied(c);
    allowed("ksh -c 'echo hi'");
  });
});

describe("bashGuardHook", () => {
  const run = (tool_name: string, tool_input: unknown) =>
    bashGuardHook(CWD)({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t" } as never, "t", { signal: new AbortController().signal });
  it("denies a bad Bash command with a reason", async () => {
    const out = (await run("Bash", { command: "git push --force" })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(/force/);
  });
  it("allows a plain push and ignores other tools", async () => {
    expect(await run("Bash", { command: "git push" })).toEqual({});
    expect(await run("Write", { command: "git push -f" })).toEqual({});
    expect(await run("Bash", {})).toEqual({});
  });
});
