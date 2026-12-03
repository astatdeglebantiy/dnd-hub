# Raspberry Pi 5

Команды рассчитаны на 64-битную Raspberry Pi OS или Debian с systemd. Выполни их на Pi из своей обычной учётной записи с доступом к sudo.

## Первая установка

Подготовь общесистемный CPython 3.15 с модулем `venv` и заголовками для сборки расширений. Интерпретатор должен быть доступен сервису systemd из каталога за пределами домашней папки.

```sh
sudo apt update
sudo apt install git build-essential curl
sudo install -d -m 0755 -o "$(id -un)" -g "$(id -gn)" /opt/dnd-hub
git clone https://github.com/astatdeglebantiy/dnd-hub.git /opt/dnd-hub
cd /opt/dnd-hub
python3.15 -m venv .venv
.venv/bin/python -m pip install --upgrade -r requirements.txt
sudo install -m 0644 deploy/dnd-hub.service /etc/systemd/system/dnd-hub.service
sudo systemctl daemon-reload
sudo systemctl enable --now dnd-hub.service
```

Проверь запуск с самой Raspberry Pi.

```sh
systemctl status dnd-hub.service
curl -fsS http://127.0.0.1:8010/health
```

Ожидаемый ответ — `{"status":"ok"}`. systemd запускает Granian от отдельного пользователя и хранит LMDB в `/var/lib/dnd-hub`, отдельно от кода. Для Cloudflare Tunnel на том же Pi укажи origin `http://127.0.0.1:8010`.

## Обновление из GitHub

Сначала проверь нужный коммит локально через `make test`. Если на Pi осталась `.venv` с предыдущей версией Python, после получения изменений создай новое окружение Python 3.15 перед установкой зависимостей. Для следующих обновлений выполни:

```sh
cd /opt/dnd-hub
git pull --ff-only &&
  .venv/bin/python -m pip install --upgrade -r requirements.txt &&
  sudo install -m 0644 deploy/dnd-hub.service /etc/systemd/system/dnd-hub.service &&
  sudo systemctl daemon-reload &&
  sudo systemctl restart dnd-hub.service
```

После обновления снова проверь `/health`. Если сервис не стартует, открой журнал.

```sh
sudo journalctl -u dnd-hub.service -n 50 --no-pager
```
