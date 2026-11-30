#!/usr/bin/env bash
# Install/manage a system service; run as root on the Linux Docker host.
set -euo pipefail

action=${1:-}
shift || true
service_user=
config=/etc/docket-updater/config.json
app=/opt/docket-updater
name=docket-updater
while (($#)); do
  case "$1" in
    --user) service_user=${2:?}; shift 2 ;;
    --config) config=${2:?}; shift 2 ;;
    --app) app=${2:?}; shift 2 ;;
    --name) name=${2:?}; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
if [[ $EUID -ne 0 ]]; then echo 'Run as root (sudo) on the Docker host.' >&2; exit 2; fi
if [[ ! $name =~ ^[a-zA-Z0-9_-]+$ || ! $config =~ ^/[a-zA-Z0-9_./-]+$ || ! $app =~ ^/[a-zA-Z0-9_./-]+$ ]]; then
  echo 'Name, config or app path is invalid.' >&2; exit 2
fi
unit=/etc/systemd/system/$name.service
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
node_path=$(command -v node)

case "$action" in
  install)
    [[ -n $service_user ]] || { echo 'Install requires --user.' >&2; exit 2; }
    id "$service_user" >/dev/null
    id -nG "$service_user" | tr ' ' '\n' | grep -qx docker || { echo 'Service user must belong to docker group.' >&2; exit 2; }
    [[ -r $config ]] || { echo "Config unreadable: $config" >&2; exit 2; }
    runuser -u "$service_user" -- test -r "$config" || { echo 'Service user cannot read config.' >&2; exit 2; }
    [[ ! -e $unit && ! -e $app ]] || { echo 'Unit or app path already exists; no overwrite.' >&2; exit 2; }
    "$node_path" "$source_dir/docket-deploy.mjs" config --config "$config" >/dev/null
    install -d -m 0755 "$app/lib" "$app/linux"
    install -m 0644 "$source_dir/docket-deploy.mjs" "$app/docket-deploy.mjs"
    : > "$app/installed-files.txt"
    for source in "$source_dir"/lib/*.mjs; do
      lib_name=$(basename "$source")
      install -m 0644 "$source" "$app/lib/$lib_name"
      printf 'lib/%s\n' "$lib_name" >> "$app/installed-files.txt"
    done
    install -m 0644 "$source_dir/linux/stop.sh" "$app/linux/stop.sh"
    unit_text=$(<"$source_dir/linux/docket-updater.service")
    unit_text=${unit_text//__USER__/$service_user}
    unit_text=${unit_text//__APP__/$app}
    unit_text=${unit_text//__NODE__/$node_path}
    unit_text=${unit_text//__CONFIG__/$config}
    printf '%s\n' "$unit_text" > "$unit"
    chmod 0644 "$unit"
    systemd-analyze verify "$unit"
    systemctl daemon-reload
    systemctl enable --now "$name.service"
    [[ $(systemctl is-enabled "$name.service") == enabled ]]
    systemctl is-active --quiet "$name.service"
    echo "PROVEN: $name enabled and running as $service_user."
    ;;
  start)
    systemctl start "$name.service"
    systemctl is-active --quiet "$name.service"
    echo "PROVEN: $name running."
    ;;
  stop)
    systemctl stop "$name.service"
    ! systemctl is-active --quiet "$name.service"
    echo "PROVEN: $name stopped cooperatively."
    ;;
  status)
    systemctl status --no-pager "$name.service"
    ;;
  remove)
    if [[ -e $unit ]]; then
      systemctl stop "$name.service"
      ! systemctl is-active --quiet "$name.service" || { echo 'Service still active.' >&2; exit 1; }
      systemctl disable "$name.service"
      rm -- "$unit"
      systemctl daemon-reload
    fi
    if [[ -d $app ]]; then
      # Refuse unknown content and links; remove only the files installed above.
      [[ ! -L $app && ! -L $app/lib && ! -L $app/linux ]] || { echo 'App has a link.' >&2; exit 1; }
      [[ -f $app/installed-files.txt && ! -L $app/installed-files.txt ]] || { echo 'Install manifest missing.' >&2; exit 1; }
      mapfile -t installed_files < "$app/installed-files.txt"
      ((${#installed_files[@]})) || { echo 'Install manifest empty.' >&2; exit 1; }
      for relative in "${installed_files[@]}"; do
        [[ $relative =~ ^lib/[a-zA-Z0-9_-]+\.mjs$ ]] || { echo 'Invalid install manifest.' >&2; exit 1; }
      done
      while IFS= read -r -d '' entry; do
        relative=${entry#"$app"/}
        case "$relative" in
          lib|linux|docket-deploy.mjs|linux/stop.sh|installed-files.txt) ;;
          lib/*.mjs) [[ " ${installed_files[*]} " == *" $relative "* ]] || { echo "Unexpected app entry: $entry" >&2; exit 1; } ;;
          *) echo "Unexpected app entry: $entry" >&2; exit 1 ;;
        esac
        [[ ! -L $entry ]] || { echo "App link: $entry" >&2; exit 1; }
      done < <(find "$app" -mindepth 1 -print0)
      for relative in "${installed_files[@]}"; do rm -- "$app/$relative"; done
      rm -- "$app/docket-deploy.mjs" "$app/linux/stop.sh" "$app/installed-files.txt"
      rmdir -- "$app/lib" "$app/linux" "$app"
    fi
    [[ ! -e $unit && ! -e $app ]]
    echo "PROVEN: $name unit and app removed; config and updater state retained."
    ;;
  *) echo 'Use install, start, stop, status or remove.' >&2; exit 2 ;;
esac
