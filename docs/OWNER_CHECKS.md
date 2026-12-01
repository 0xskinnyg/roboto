# Owner checks

Steps only the owner can do. Roboto may not change `agents/`, `SPEC.md`, `docs/DECISIONS.md` or the
`[guard] protected` list in `roboto.toml`, so these three items wait for a person. Each section says what to do
and which backlog item it closes.

## 1. Vercel knowledge (closes M2)

Edit `agents/executor.md` and add this paragraph before the line "End with a report in this shape:":

```markdown
Vercel: before you change CI/CD or deploy config, run `npx vercel@latest docs search|inspect` and
`kb search|inspect` to read the current docs. Run no other Vercel command; Roboto does the deploys.
```

Commit it yourself (Roboto cannot). Then ask Roboto to add the allowed-commands note to `docs/`: a short list of
the permitted Vercel commands, saying the guard denies every other one. Add that as a new backlog task.

## 2. Read-only API (closes S11)

The executor may only write inside its `owns` list. Today that list does not include `apps/api/**`.

1. Widen it to include `apps/api/**`. The list is the `owns:` line in the front matter of `agents/executor.md`
   (a protected file, so by hand). If the guard in `roboto.toml` (`[guard] protected`) is what blocks the task,
   adjust it there too.
2. Or run `roboto decide` and answer the "widen scope" decision. That only writes
   `.roboto/decisions/<id>.patch` as a note; it never edits a protected file, so you still make the edit by hand.
3. Re-add S11 to `backlog.md` as an open task, so Roboto picks it up again.

## 3. Model ids and sign-in (closes KAN-72)

1. Confirm the real OpenAI model ids you want (the backlog item mentions "luna", "sol" and "astra"; check the
   exact ids with OpenAI, do not guess).
2. Decide how Codex signs in: your ChatGPT account, or an API key. Prefer ChatGPT sign-in if it works, and fall
   back to an API key if it does not. See [PROVIDERS.md](PROVIDERS.md).
3. For each id, check that it works:

   ```sh
   roboto models set executor codex/<id>
   roboto models
   ```

   Undo a try with `roboto models reset executor`.
4. Report which ids work, and the sign-in choice, so Roboto can update the docs and close KAN-72.
