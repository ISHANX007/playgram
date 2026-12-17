# Run playgram on your Android phone with Termux

Your phone can be the server. playgram has no dependencies and uses very little battery: it waits for Telegram updates and checks Google every few minutes.

## Install

Install [Termux from F-Droid](https://f-droid.org/packages/com.termux/) (the Play Store version is outdated), then:

```bash
pkg update
pkg install nodejs-lts git
npm install -g github:ISHANX007/playgram
mkdir -p ~/playgram && cd ~/playgram
```

Copy your `service-account.json` into `~/playgram` (for example with `termux-setup-storage` and `cp ~/storage/downloads/service-account.json .`), then:

```bash
playgram init
set -a; . ./.env; set +a
playgram check
```

## Keep it running

```bash
termux-wake-lock          # stops Android from sleeping Termux
cd ~/playgram && set -a && . ./.env && set +a && playgram start
```

To keep it running after you close the app, use `tmux` (`pkg install tmux`, run `tmux`, start playgram, then press `Ctrl+b` then `d` to leave it running). Also turn off battery optimisation for Termux in Android settings.

To start it when the phone boots, install **Termux:Boot** from F-Droid and create `~/.termux/boot/playgram`:

```bash
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
cd ~/playgram
set -a; . ./.env; set +a
exec playgram start >> ~/playgram/playgram.log 2>&1
```

Then `chmod +x ~/.termux/boot/playgram`.

## Update

```bash
npm install -g github:ISHANX007/playgram
```

Your config and state stay in `~/playgram`.
