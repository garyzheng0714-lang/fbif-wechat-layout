#!/bin/bash
# shellcheck disable=SC2154 # REAL_* 等由 harness.env 给
# 部署事务试跑台的假命令（tests/helpers/deploy-transaction-harness.mjs 用）：按调用名分派。
# systemctl、curl、nginx、systemd-analyze、stat、chown、date、sleep 是假的，回答得像服务器上一样；
# install、mv、cp、rm、ln、touch、chmod、sed、python3 先记一笔再交给真的。macOS 自带 bash 3.2，这里不用关联数组。
H=${0%/bin/*}
# shellcheck source=/dev/null
. "$H/harness.env"
name=${0##*/}

record() {
  { printf '%s' "$name"; printf '\037%s' "$@"; printf '\n'; } >>"$LOG"
}

# 注入故障：$H/fail 每行「次数<TAB>命令行片段<TAB>先放过几次<TAB>信号」。命中的放过前几次，接下来几次返回失败；
# 写了信号（TERM）就不返回失败，而是给脚本发这个信号，像 Actions 取消部署时那样。
injected() {
  local line="$name $*" i=0 times pattern after signal seen
  [[ -f $H/fail ]] || return 1
  while IFS=$'\t' read -r times pattern after signal; do
    i=$((i + 1))
    [[ $line == *"$pattern"* ]] || continue
    seen=0
    if [[ -f $H/fail.$i ]]; then seen=$(<"$H/fail.$i"); fi
    seen=$((seen + 1))
    echo "$seen" >"$H/fail.$i"
    ((seen > after && seen <= after + times)) || continue
    if [[ -n $signal ]]; then
      printf '!signal %s\n' "$signal" >>"$LOG"
      kill -s "$signal" "$PPID"
      return 1
    fi
    printf '!injected\n' >>"$LOG"
    return 0
  done <"$H/fail"
  return 1
}

# 记下此刻线上各产物（$H/live 每行「名字<TAB>路径」），由 harness 认出是旧版、新版还是缺。
snapshot() {
  local n=0 dir key rel
  if [[ -f $H/snap/count ]]; then n=$(<"$H/snap/count"); fi
  n=$((n + 1))
  echo "$n" >"$H/snap/count"
  dir=$H/snap/$n
  "$REAL_mkdir" -p "$dir"
  while IFS=$'\t' read -r key rel; do
    if [[ -e $ROOT$rel || -L $ROOT$rel ]]; then
      "$REAL_cp" -a "$ROOT$rel" "$dir/$key"
    fi
  done <"$H/live"
  printf '@snapshot\037%s\n' "$n" >>"$LOG"
}

case $name in
  systemctl)
    record "$@"
    injected "$@" && exit 1
    case $1 in
      show)
        unit=${4:-}
        case ${2#--property=} in
          # 和 systemd 一样：单元文件不在，就没有能 reload 的服务。
          CanReload) if [[ -e $ROOT/etc/systemd/system/$unit.service ]]; then echo yes; else echo no; fi ;;
          FragmentPath) echo "$ROOT/etc/systemd/system/$unit.service" ;;
          EnvironmentFiles)
            # 和线上一样：fbif-api 的 drop-in publish-env.conf 让 publish.env 在 .env 后再读一遍，中台文件最后。
            case $unit in
              fbif-api)
                printf '%s (ignore_errors=no)\n' "$ROOT/var/www/api/publish.env" "$ROOT/var/www/api/.env"
                printf '%s (ignore_errors=yes)\n' "$ROOT/var/www/api/publish.env" "$ROOT/etc/fbif-hub/env/layout.env"
                ;;
              *)
                printf '%s (ignore_errors=no)\n' "$ROOT/var/www/render-service.env"
                printf '%s (ignore_errors=yes)\n' "$ROOT/etc/fbif-hub/env/render.env"
                ;;
            esac
            ;;
        esac
        ;;
      is-active | is-enabled)
        unit=${!#}
        case $unit in
          fbif-monitor-watchdog.* | fbif-monitoring-report.*) [[ -e $ROOT/etc/systemd/system/$unit ]] || exit 3 ;;
        esac
        ;;
      daemon-reload | reload | restart | enable | disable) snapshot ;;
    esac
    ;;
  curl)
    if [[ " $* " == *" @- "* ]]; then
      IFS= read -r header || true
      record "$@"
      printf '  stdin %s\n' "$header" >>"$LOG"
    else
      record "$@"
    fi
    injected "$@" && exit 22
    case ${!#} in
      */api/publish/readiness) printf '{"ready":true}' ;;
      */api/oss-upload) printf '{"results":{"deploy-probe.png":"https://img.example.invalid/deploy-probe.png"}}' ;;
      *) printf '{"status":"ok","config_schema_version":"1"}' ;;
    esac
    ;;
  nginx | systemd-analyze)
    record "$@"
    injected "$@" && exit 1
    if [[ $name == nginx ]]; then snapshot; fi
    ;;
  stat)
    # 脚本只这样调：stat -c '%u %a' -- FILE。试跑不以 root 跑，属主一律当 root，权限照实。
    record "$@"
    injected "$@" && exit 1
    printf '0 %s\n' "$("$REAL_stat" -c %a -- "${!#}")"
    ;;
  chown) record "$@" ;;
  date) printf '2026-12-15T00:00:00Z\n' ;;
  sleep) ;;
  find)
    # 只在没有 GNU find 的机器上用（macOS）。脚本只这样调：
    # find DIR -mindepth 1 -maxdepth 1 -type d ! -name '.pending-*' -printf '%T@ %f\n'
    if [[ $# -ne 12 || "$2 $3 $4 $5 $6 $7 $8 $9 ${11}" != '-mindepth 1 -maxdepth 1 -type d ! -name -printf' || ${12} != '%T@ %f\n' ]]; then
      echo "harness find shim: unsupported call: $*" >&2
      exit 2
    fi
    for entry in "$1"/* "$1"/.[!.]*; do
      [[ -d $entry && ! -L $entry ]] || continue
      base=${entry##*/}
      # shellcheck disable=SC2053 # 有意按 glob 比
      [[ $base == ${10} ]] && continue
      printf '%s %s\n' "$("$REAL_stat" -c %Y -- "$entry")" "$base"
    done
    ;;
  sed)
    record "$@"
    if [[ ${1:-} == -i && $REAL_sed_gnu != 1 ]]; then exec "$REAL_sed" -i '' "${@:2}"; fi
    exec "$REAL_sed" "$@"
    ;;
  *)
    record "$@"
    real=REAL_$name
    exec "${!real}" "$@"
    ;;
esac
