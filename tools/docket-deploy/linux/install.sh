#!/usr/bin/env bash
# Host-side systemd updater. Sourcing defines run_install for an isolated test harness.
set -euo pipefail

read_owner() {
  local marker=$1
  [[ -f $marker && ! -L $marker ]] || return 1
  mapfile -t owner < "$marker"
  [[ ${owner[0]:-} == docket-updater:v2 && ${#owner[@]} == 9 &&
     ${owner[8]:-} =~ ^[a-f0-9]{64}$ ]]
}

assert_owned() {
  [[ ! -L $app ]] || { echo "Refusing linked app $app." >&2; return 1; }
  if ! read_owner "$app/.docket-updater-owner"; then
    echo "Refusing unowned installation at $app." >&2; return 1
  fi
  [[ ${owner[1]} == "$name" && ${owner[6]} == "$app" && ${owner[7]} == "$unit" ]] || {
    echo 'Ownership marker does not match this service.' >&2; return 1;
  }
  if [[ -e $unit || -L $unit ]]; then
    if [[ ! -f $unit || -L $unit || $(sha256sum "$unit" | cut -d' ' -f1) != "${owner[8]}" ]]; then
      echo "Refusing unowned or changed unit $unit." >&2; return 1
    fi
  fi
}

remove_app() {
  assert_owned
  [[ ! -L $app && ! -L $app/lib && ! -L $app/linux && ! -L $app/state ]] || {
    echo 'Installation contains a link.' >&2; return 1;
  }
  [[ -f $app/installed-files.txt && ! -L $app/installed-files.txt ]] || {
    echo 'Install manifest missing.' >&2; return 1;
  }
  mapfile -t installed_files < "$app/installed-files.txt"
  ((${#installed_files[@]})) || { echo 'Install manifest empty.' >&2; return 1; }
  local relative entry
  for relative in "${installed_files[@]}"; do
    [[ $relative =~ ^lib/[a-zA-Z0-9_-]+\.mjs$ ]] || { echo 'Invalid install manifest.' >&2; return 1; }
  done
  while IFS= read -r -d '' entry; do
    relative=${entry#"$app"/}
    case "$relative" in
      lib|linux|state|docket-deploy.mjs|linux/stop.sh|config.json|installed-files.txt|.docket-updater-owner) ;;
      lib/*.mjs) [[ " ${installed_files[*]} " == *" $relative "* ]] || { echo "Unexpected app entry: $entry" >&2; return 1; } ;;
      state/*) ;;
      *) echo "Unexpected app entry: $entry" >&2; return 1 ;;
    esac
    [[ ! -L $entry ]] || { echo "Link in installation: $entry" >&2; return 1; }
  done < <(find "$app" -mindepth 1 -print0)
  if [[ -d $app/state ]]; then
    while IFS= read -r -d '' entry; do
      if [[ -d $entry ]]; then rmdir -- "$entry"; else rm -- "$entry"; fi
    done < <(find "$app/state" -mindepth 1 -depth -print0)
    rmdir -- "$app/state"
  fi
  for relative in "${installed_files[@]}"; do rm -- "$app/$relative"; done
  rm -- "$app/docket-deploy.mjs" "$app/linux/stop.sh" "$app/config.json" \
    "$app/installed-files.txt" "$app/.docket-updater-owner"
  rmdir -- "$app/lib" "$app/linux" "$app"
}

run_install() {
  local action=${1:-} source_dir node_path source_hash unit_text service_group
  local resolved_config resolved_app unit_hash
  shift || true
  local service_user= config=/etc/docket-updater/config.json
  app=/opt/docket-updater name=docket-updater
  local unit_dir=/etc/systemd/system
  while (($#)); do
    case "$1" in
      --user) service_user=${2:?}; shift 2 ;;
      --config) config=${2:?}; shift 2 ;;
      --app) app=${2:?}; shift 2 ;;
      --name) name=${2:?}; shift 2 ;;
      --unit-dir) unit_dir=${2:?}; shift 2 ;;
      *) echo "Unknown option: $1" >&2; return 2 ;;
    esac
  done
  if [[ ! $name =~ ^[a-zA-Z0-9_-]+$ || ! $config =~ ^/[a-zA-Z0-9_./\ -]+$ ||
        ! $app =~ ^/[a-zA-Z0-9_./\ -]+$ || ! $unit_dir =~ ^/[a-zA-Z0-9_./\ -]+$ ]]; then
    echo 'Name, config or app path is invalid.' >&2; return 2
  fi
  unit=$unit_dir/$name.service
  source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
  node_path=$(command -v node)
  case "$action" in
    install)
      [[ -n $service_user ]] || { echo 'Install requires --user.' >&2; return 2; }
      id "$service_user" >/dev/null
      id -nG "$service_user" | tr ' ' '\n' | grep -qx docker || { echo 'Service user must belong to docker group.' >&2; return 2; }
      service_group=$(id -gn "$service_user")
      [[ -r $config ]] || { echo "Config unreadable: $config" >&2; return 2; }
      resolved_config=$(realpath -e -- "$config")
      resolved_app=$(realpath -m -- "$app")
      if [[ $resolved_config == "$resolved_app" || $resolved_config == "$resolved_app/"* ]]; then
        echo 'Source config must be outside the owned install app.' >&2; return 2
      fi
      runuser -u "$service_user" -- test -r "$config" || { echo 'Service user cannot read source config.' >&2; return 2; }
      "$node_path" "$source_dir/docket-deploy.mjs" config --config "$config" >/dev/null
      source_hash=$(sha256sum "$config" | cut -d' ' -f1)
      if [[ -e $app || -L $app || -e $unit || -L $unit ]]; then
        assert_owned
        [[ -e $app && -e $unit ]] || { echo 'Owned installation is incomplete; remove it before reinstalling.' >&2; return 1; }
        if [[ ${owner[2]} == "$service_user" && ${owner[3]} == "$config" &&
              ${owner[4]} == "$source_hash" && ${owner[5]} == "$node_path" ]]; then
          [[ -f $app/config.json && -d $app/state ]] || { echo 'Owned installation is incomplete.' >&2; return 1; }
          echo "PROVEN: $name already installed with identical settings; no changes."
          return 0
        fi
        systemctl stop "$name.service"
        ! systemctl is-active --quiet "$name.service" || { echo 'Service still active.' >&2; return 1; }
        remove_app
      fi
      install -d -m 0755 "$app/lib" "$app/linux"
      install -d -o "$service_user" -g "$service_group" -m 0700 "$app/state"
      "$node_path" -e 'const fs=require("fs");const c=JSON.parse(fs.readFileSync(process.argv[1],"utf8").replace(/^\uFEFF/,""));c.stateDir=process.argv[2];fs.writeFileSync(process.argv[3],JSON.stringify(c,null,2))' \
        "$config" "$app/state" "$app/config.json"
      chown "$service_user:$service_group" "$app/config.json"
      chmod 0600 "$app/config.json"
      "$node_path" "$source_dir/docket-deploy.mjs" config --config "$app/config.json" >/dev/null
      install -m 0644 "$source_dir/docket-deploy.mjs" "$app/docket-deploy.mjs"
      : > "$app/installed-files.txt"
      local source lib_name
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
      unit_text=${unit_text//__CONFIG__/$app/config.json}
      printf '%s\n' "$unit_text" > "$unit"
      chmod 0644 "$unit"
      systemd-analyze verify "$unit"
      unit_hash=$(sha256sum "$unit" | cut -d' ' -f1)
      printf 'docket-updater:v2\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n' \
        "$name" "$service_user" "$config" "$source_hash" "$node_path" "$app" "$unit" "$unit_hash" > "$app/.docket-updater-owner"
      systemctl daemon-reload
      systemctl enable --now "$name.service"
      [[ $(systemctl is-enabled "$name.service") == enabled ]]
      systemctl is-active --quiet "$name.service"
      echo "PROVEN: $name enabled and running as $service_user; config and state owned."
      ;;
    start)
      assert_owned
      systemctl start "$name.service"
      systemctl is-active --quiet "$name.service"
      echo "PROVEN: $name running."
      ;;
    stop)
      assert_owned
      systemctl stop "$name.service"
      ! systemctl is-active --quiet "$name.service"
      echo "PROVEN: $name stopped cooperatively."
      ;;
    status)
      assert_owned
      systemctl status --no-pager "$name.service"
      ;;
    remove)
      if [[ ! -e $app && ! -L $app && ! -e $unit && ! -L $unit ]]; then echo "PROVEN: $name already removed."; return 0; fi
      assert_owned
      if [[ -e $unit ]]; then
        systemctl stop "$name.service"
        ! systemctl is-active --quiet "$name.service" || { echo 'Service still active.' >&2; return 1; }
      fi
      # Preflight app ownership before changing the unit. remove_app rechecks it.
      [[ -e $app/.docket-updater-owner ]] || { echo 'Install marker missing.' >&2; return 1; }
      remove_app
      if [[ -e $unit ]]; then
        systemctl disable "$name.service"
        rm -- "$unit"
        systemctl daemon-reload
      fi
      [[ ! -e $app && ! -e $unit ]]
      echo "PROVEN: $name app, owned config and state removed; journal logs retained."
      ;;
    *) echo 'Use install, start, stop, status or remove.' >&2; return 2 ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  if [[ $EUID -ne 0 ]]; then echo 'Run as root (sudo) on the Docker host.' >&2; exit 2; fi
  run_install "$@"
fi
