# Deploying to a VPS

Run Roboto as a systemd service on a small Linux server (Debian or Ubuntu shown). Roboto works in a **dedicated clone** of your repository, on the base branch, with a clean tree. Do not use that clone for anything else.

## 1. Create a `roboto` user

```sh
sudo adduser --disabled-password --gecos "" roboto
```

## 2. Install Node 22 and pnpm

```sh
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
sudo corepack enable
node -v   # v22.x
```

If `corepack` is missing, use `sudo npm i -g pnpm`.

## 3. Set the git identity

Roboto commits as this identity. Switch to the user first:

```sh
sudo -iu roboto
git config --global user.name "Roboto"
git config --global user.email "roboto@example.com"
```

## 4. Add an SSH deploy key with write access

Still as `roboto`:

```sh
ssh-keygen -t ed25519 -N "" -C "roboto deploy key" -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub
```

In your repository's settings (GitHub: Settings, Deploy keys), add the public key and tick **Allow write access**. Roboto needs it to push. Then trust the host:

```sh
ssh-keyscan github.com >> ~/.ssh/known_hosts
```

## 5. Clone and build

Still as `roboto`. The unit file expects `/home/roboto/roboto` as the clone; the bundle is at `apps/cli/dist/roboto.mjs`.

```sh
git clone git@github.com:YOU/YOUR-REPO.git ~/roboto
cd ~/roboto
pnpm install --frozen-lockfile
pnpm build
node apps/cli/dist/roboto.mjs --version
```

(If the repository you want Roboto to develop is not Roboto itself, clone Roboto elsewhere, build it there, and point `WorkingDirectory=` at the target clone; keep `ExecStart=` on the Roboto bundle.)

## 6. Write the environment file

Back as a sudoer (`exit`):

```sh
sudo mkdir -p /etc/roboto
sudo tee /etc/roboto/roboto.env >/dev/null <<'ENV'
ANTHROPIC_API_KEY=sk-ant-...
ENV
sudo chown roboto: /etc/roboto/roboto.env
sudo chmod 600 /etc/roboto/roboto.env
```

The file holds a secret; keep it out of the clone and out of git.

## 7. Run `roboto doctor`

Check everything as the service user, with the same environment:

```sh
sudo -iu roboto bash -c 'set -a; . /etc/roboto/roboto.env; set +a; cd ~/roboto && node apps/cli/dist/roboto.mjs doctor'
```

Fix anything it reports as required before going on.

## 8. Install and start the service

```sh
sudo cp /home/roboto/roboto/scripts/roboto.service /etc/systemd/system/roboto.service
sudo systemctl daemon-reload
sudo systemctl enable --now roboto
systemctl status roboto
```

If your paths differ, edit `User=`, `WorkingDirectory=` and `ExecStart=` in the copied unit first. The unit runs `roboto run --foreground` and restarts on failure after 30 seconds.

## Logs

```sh
journalctl -u roboto -f                      # service output
sudo -iu roboto bash -c 'cd ~/roboto && node apps/cli/dist/roboto.mjs logs -f'   # Roboto's event log
```

## Updating

```sh
sudo systemctl stop roboto
sudo -iu roboto bash -c 'cd ~/roboto && git pull --ff-only && pnpm install --frozen-lockfile && pnpm build'
sudo systemctl start roboto
```
