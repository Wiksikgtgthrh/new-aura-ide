# Aura IDE как настольное приложение (ярлык на рабочем столе + обновления)

Сейчас вы запускаете редактор из терминала (`./scripts/code.sh`). Aura IDE — это
форк VS Code, а значит его можно собрать в обычное настольное приложение
(Electron), которое запускается по двойному клику на иконке, как любое другое.

## Linux

```bash
./scripts/install-desktop.sh
```

Скрипт:
1. собирает приложение (`npm run gulp vscode-linux-x64`);
2. ставит его в `~/.local/share/aura-ide`;
3. создаёт ярлык `Aura IDE` в меню приложений и на рабочем столе.

После этого просто кликаете по иконке — приложение открывается как обычное окно.

## Windows

```bat
scripts\install-desktop.bat
```

Собирает `vscode-win32-x64` и создаёт ярлык «Aura IDE» на рабочем столе
(устанавливается в `%LOCALAPPDATA%\Programs\AuraIDE`).

## Обновления

Основной механизм — **встроенный авто-апдейт VS Code через свой сервер**.
Установленная копия при старте и раз в час запрашивает

```
GET https://auraide.xyz/api/update/win32-x64-user/ide/<commit>
```

и получает либо `204` («обновлений нет»), либо JSON с url установщика и
sha256. При наличии обновления клиент сам скачивает `IDESetup.exe`, сверяет
хеш и ставит его поверх в фоне — рассылать exe вручную больше не нужно.

Что где лежит:

| Что | Где |
| --- | --- |
| Фид обновлений (204/JSON) | `scripts/ide-update-server.mjs`, systemd-юнит `scripts/ide-updates/ide-update.service`, порт 3211 |
| Установщик | `/opt/ide-updates/public/IDESetup.exe` → `https://auraide.xyz/updates/IDESetup.exe` |
| Дескриптор релиза | `/opt/ide-updates/latest.json` (`version` = commit, `productVersion`, `url`, `sha256hash`) |
| Маршруты Caddy | `scripts/ide-updates/Caddyfile.snippet` |
| Публикация | `bash scripts/publish-ide-update.sh` |

Порядок публикации: **commit → push в GitHub → `publish-ide-update.sh`**.
Commit — это версия: если собрать поверх незакоммиченных изменений, клиенты
не увидят разницы и обновление не предложат (скрипт такую сборку запрещает).

Резервный механизм для разработки — `./scripts/update-aura.sh`: `git pull`,
пересборка и переустановка локально.

## Фоновое обновление: обязательные условия

Чтобы обновление ставилось само, без нажатия «Обновить», нужны все три условия:

1. `"win32VersionedUpdate": true` в `product.json`. Без него клиент не запускает
   фоновую установку, не чистит старые версии и не перезапускается после апдейта.
2. Приложение установлено **user-install** (`IDESetup.exe` с `PrivilegesRequired=lowest`).
   Проверка `isInnoSetupInstall()` ищет `unins000.exe` рядом с `IDE.exe`; просто
   скопированная папка (`xcopy`, zip) фоновые обновления не получает.
3. Версия в сборке отличается от `version` в `latest.json`.

С `win32VersionedUpdate` раскладка становится такой:

```
%LOCALAPPDATA%\Programs\IDE\
  IDE.exe
  <commit-10>\resources\app\...   — код и расширения текущей версии
  resources\default_app.asar      — нужен Electron (в таких сборках пропадает)
  tools\inno_updater.exe
  bin\ide.cmd
  unins000.exe                    — появляется только после установки IDESetup.exe
```

Проверка корректности сборки перед публикацией: `node scripts/check-ide-release.mjs`.
Он сверяет флаг, совпадение коммита с HEAD, наличие папки версии, target установщика
и выводит sha256/размер для `latest.json`.

### Раскладка и ICU (исправлено)

При `win32VersionedUpdate: true` упаковщик кладёт почти всё в `<commit-10>\`, а Electron
(официальный, не патченный Microsoft) ищет `icudtl.dat`, `*.pak`, `*.dll`, `locales`
и `resources\app` в корне установки. Без них приложение падает ещё до JS:

```
[ERROR:base\i18n\icu_util.cc:232] Invalid file descriptor to ICU data received.
```

Симптом: `IDE.exe` завершается с кодом `-2147483645` (0x80000003, STATUS_BREAKPOINT).

Три места, которые это чинят (все уже в дереве):

1. `build/gulpfile.vscode.ts` → `restoreElectronRootForVersionedLayoutTask`: после
   упаковки копирует корневые файлы Electron обратно и ставит junction
   `resources\app` → `<commit-10>\resources\app` (junction ≈ 0 байт, не копия 600 МБ).
2. `build/win32/code.iss` → `RestoreVersionedElectronRoot`: то же делает установщик,
   потому что `inno_updater --gc` вычищает из корня всё, кроме exe, папки версии и bin.
3. `src/vs/platform/update/electron-main/updateService.win32.ts` → `restoreElectronRoot`:
   приложение при каждом старте запускает тот же `inno_updater --gc` в `collectGarbage`,
   поэтому сразу после gc возвращает корневые файлы.

Проверка на живой установке: `IDE.exe --version` печатает версию, а не ошибку ICU,
и в корне установки присутствуют `icudtl.dat`, `resources.pak`, `chrome_*.pak`,
`*.dll`, `locales\`, `resources\default_app.asar` и `resources\app` (junction).

## Что это значит

- Икон на рабочем столе — да, после `install-desktop.sh` / `install-desktop.bat`.
- Изменения доходят до пользователей сами: закоммитили, запустили
  `publish-ide-update.sh` — у всех появилось «Доступно обновление».
- Кто не хочет ждать — «Проверить обновления» в редакторе.
