#!/usr/bin/env bash
# Хламкейс: установка и обновление на Ubuntu 24.04 одной командой:
#   curl -fsSL https://raw.githubusercontent.com/vilam0652-hue/khlamkeys/main/server/install.sh | sudo bash
# Повторный запуск обновляет игру до свежей версии и сохраняет базу и настройки.
# Без вопросов: curl ... | sudo DOMAIN=game.example.ru BOT_TOKEN=... CHANNEL=mychannel bash
set -euo pipefail

REPO="https://github.com/vilam0652-hue/khlamkeys.git"
APP=/opt/khlamkeys
DATA=/var/lib/khlamkeys
ENVF=/etc/khlamkeys.env
SVC=khlamkeys

say()  { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die()  { printf '\n\033[1;31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "запусти через sudo"
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || warn "Скрипт проверен на Ubuntu 24.04, у тебя ${PRETTY_NAME:-неизвестная система}. Пробую дальше."

TTY=""
if [ -r /dev/tty ] && (exec </dev/tty) 2>/dev/null; then TTY=/dev/tty; fi
ask() { # ask VAR "вопрос" [default] [secret]
  local var=$1 q=$2 def=${3:-} sec=${4:-} ans=""
  if [ -n "${!var:-}" ] || [ -z "$TTY" ]; then printf -v "$var" '%s' "${!var:-$def}"; return; fi
  if [ -n "$sec" ]; then read -rsp "$q: " ans <"$TTY"; echo >"$TTY"; else read -rp "$q${def:+ [$def]}: " ans <"$TTY"; fi
  printf -v "$var" '%s' "${ans:-$def}"
}

# старые настройки при обновлении
OLD_DOMAIN=""; OLD_TOKEN=""; OLD_CHANNEL=""; OLD_PORT=""
if [ -f "$ENVF" ]; then
  OLD_DOMAIN=$(sed -n 's#^PUBLIC_URL=https://##p' "$ENVF")
  OLD_TOKEN=$(sed -n 's/^BOT_TOKEN=//p' "$ENVF")
  OLD_CHANNEL=$(sed -n 's/^CHANNEL=//p' "$ENVF")
  OLD_PORT=$(sed -n 's/^PORT=//p' "$ENVF")
fi

say "Ставлю системные пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg git debian-keyring debian-archive-keyring apt-transport-https >/dev/null

IP=$(curl -4 -fsS --max-time 8 https://api.ipify.org || true)
DEF_DOMAIN=${OLD_DOMAIN:-${IP:+$IP.sslip.io}}

echo
echo "Адрес сайта. Если своего домена нет, просто нажми Enter: возьму бесплатный $DEF_DOMAIN."
echo "Свой домен сначала направь A-записью на IP сервера${IP:+ ($IP)}."
ask DOMAIN "Домен" "$DEF_DOMAIN"
DOMAIN=$(printf '%s' "$DOMAIN" | sed -E 's#^https?://##; s#/.*$##' | tr 'A-Z' 'a-z')
[ -n "$DOMAIN" ] || die "не удалось определить адрес сервера, укажи DOMAIN"

if [ -z "${BOT_TOKEN:-}" ] && [ -n "$OLD_TOKEN" ]; then BOT_TOKEN=$OLD_TOKEN; fi
if [ -z "${BOT_TOKEN:-}" ]; then
  echo
  echo "Токен Telegram-бота от @BotFather (ввод скрыт). Enter — без бота: игра будет работать как сайт."
  ask BOT_TOKEN "Токен бота" "" secret
fi
if [ -n "${BOT_TOKEN:-}" ] && ! printf '%s' "$BOT_TOKEN" | grep -Eq '^[0-9]+:[A-Za-z0-9_-]{30,}$'; then die "токен бота выглядит неправильно"; fi
if [ -z "${CHANNEL:-}" ] && [ -n "$OLD_CHANNEL" ]; then CHANNEL=$OLD_CHANNEL; fi
if [ -n "${BOT_TOKEN:-}" ] && [ -z "${CHANNEL:-}" ]; then
  echo
  echo "Канал для задания «Подпишись» (например mychannel). Бота нужно добавить в канал админом. Enter — без канала."
  ask CHANNEL "Канал" ""
fi
CHANNEL=$(printf '%s' "${CHANNEL:-}" | sed -E 's#^https?://t\.me/##; s#^@##')

# порты 80 и 443 нужны Caddy для HTTPS
for p in 80 443; do
  who=$(ss -ltnpH "sport = :$p" 2>/dev/null | grep -o 'users:(("[^"]*' | head -1 | cut -d'"' -f2 || true)
  if [ -n "$who" ] && [ "$who" != "caddy" ]; then
    die "порт $p занят программой «$who». Останови её (например: systemctl disable --now $who) и запусти установку ещё раз."
  fi
done

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  say "Ставлю Node.js 24"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
node -e "require('node:sqlite')" 2>/dev/null || die "в Node.js $(node -v) нет node:sqlite, нужна версия 22.5 или новее"

if ! command -v caddy >/dev/null; then
  say "Ставлю Caddy (HTTPS-сертификат получит сам)"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi

# внутренний порт игры: редкий, и если занят чужой программой — берём случайный свободный
busy() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; }
APORT=${APP_PORT:-${OLD_PORT:-38471}}
systemctl stop $SVC 2>/dev/null || true
while busy "$APORT"; do APORT=$(shuf -i 20000-60999 -n 1); done
echo "Внутренний порт игры: $APORT (наружу не открывается, снаружи только 80/443 через Caddy)"

say "Скачиваю игру в $APP"
id khlam >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin khlam
if [ -d "$APP/.git" ]; then
  git -C "$APP" fetch -q origin main && git -C "$APP" reset -q --hard origin/main
else
  rm -rf "$APP"; git clone -q --depth 1 "$REPO" "$APP"
fi
mkdir -p "$DATA"; chown -R khlam:khlam "$DATA"; chmod 750 "$DATA"

umask 077
cat > "$ENVF" <<EOF
PORT=$APORT
HOST=127.0.0.1
PUBLIC_URL=https://$DOMAIN
BOT_TOKEN=${BOT_TOKEN:-}
CHANNEL=$CHANNEL
DATA_DIR=$DATA
TZ=Europe/Moscow
EOF
chown root:khlam "$ENVF"; chmod 640 "$ENVF"
umask 022

cat > /etc/systemd/system/$SVC.service <<EOF
[Unit]
Description=Khlamkeys game server
After=network-online.target
Wants=network-online.target

[Service]
User=khlam
Group=khlam
WorkingDirectory=$APP/server
EnvironmentFile=$ENVF
ExecStart=/usr/bin/env node $APP/server/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA

[Install]
WantedBy=multi-user.target
EOF

say "Настраиваю Caddy для $DOMAIN"
CF=/etc/caddy/Caddyfile
if [ -f "$CF" ] && ! grep -q '# khlamkeys' "$CF"; then cp "$CF" "$CF.bak.$(date +%s)"; fi
cat > "$CF" <<EOF
# khlamkeys
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$APORT
}
EOF
caddy validate --config "$CF" --adapter caddyfile >/dev/null 2>&1 || die "Caddy не принял конфиг $CF"

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
fi

systemctl daemon-reload
systemctl enable -q $SVC caddy
systemctl restart $SVC
systemctl reload caddy 2>/dev/null || systemctl restart caddy

say "Проверяю"
ok=""
for i in $(seq 1 20); do
  if curl -fsS --max-time 3 http://127.0.0.1:$APORT/api/ping >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
[ -n "$ok" ] || { journalctl -u $SVC -n 30 --no-pager; die "сервер игры не запустился"; }
for i in $(seq 1 30); do
  if curl -fsS --max-time 5 "https://$DOMAIN/api/ping" >/dev/null 2>&1; then ok=2; break; fi
  sleep 2
done

echo
if [ "$ok" = 2 ]; then printf '\033[1;32mГотово! Игра работает: https://%s\033[0m\n' "$DOMAIN"
else warn "Игра запущена, но HTTPS для $DOMAIN ещё не готов. Проверь, что домен смотрит на этот сервер и порты 80/443 открыты у хостера. Логи: journalctl -u caddy -n 50"; fi
BOTNAME=$(journalctl -u $SVC -n 50 --no-pager 2>/dev/null | grep -o 'Бот @[A-Za-z0-9_]*' | tail -1 | cut -d@ -f2 || true)
[ -n "$BOTNAME" ] && echo "Бот: https://t.me/$BOTNAME (кнопка «Играть» уже настроена)"
echo "APK для Android: https://$DOMAIN/app.apk"
echo "Обновить игру: запусти эту же команду ещё раз. Логи: journalctl -u $SVC -f"
