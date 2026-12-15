#!/bin/sh
# 客户投稿（FoodTalks-客户投稿，在杭州主力服务器）和排版工具（2026-11-30 起在上海内部工具服务器）之间的 SSH 加密通道。
# 两边程序都照旧只认本机地址，通道把它们接起来：
#   杭州 127.0.0.1:9011  → 上海 127.0.0.1:9011   投稿测试站调排版工具测试线的专用入口（api/contrib_line.go）
#   杭州 127.0.0.1:9012  → 上海 127.0.0.1:9012   投稿正式站调排版工具正式线的专用入口（2026-12-03 起）
#   上海 127.0.0.1:18230 → 杭州 127.0.0.1:18230  排版工具测试线回报投稿状态
#   上海 127.0.0.1:18232 → 杭州 127.0.0.1:18232  排版工具正式线回报投稿状态
# 杭州建 systemd 服务 fbif-contrib-tunnel（专用用户、专用钥匙、上海的主机公钥写死）；上海的专用用户只许转这四个端口，
# 不能登录、不能执行命令。从本机执行，可重复执行。主机、端口在 deploy/scripts/topology.sh。
set -eu
# shellcheck source=deploy/scripts/topology.sh
. "$(dirname -- "$0")/scripts/topology.sh"
A=$CONTRIB_SSH
B=$LAYOUT_SSH
B_ADDR=$LAYOUT_HOST
L1=127.0.0.1:$CONTRIB_TEST_PORT
L2=127.0.0.1:$CONTRIB_PROD_PORT
R1=127.0.0.1:$CONTRIB_TEST_STATUS_PORT
R2=127.0.0.1:$CONTRIB_PROD_STATUS_PORT
USER_NAME=fbif-contrib-tunnel
DIR=/etc/fbif-contrib-tunnel
command ssh "$A" "set -eu
  id $USER_NAME >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin $USER_NAME
  install -d -m 750 -o root -g $USER_NAME $DIR
  [ -f $DIR/key ] || ssh-keygen -q -t ed25519 -N '' -C $USER_NAME@A -f $DIR/key
  chown root:$USER_NAME $DIR/key $DIR/key.pub
  chmod 640 $DIR/key"
PUB=$(command ssh "$A" "cat $DIR/key.pub")
command ssh "$B" "set -eu
  id $USER_NAME >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/$USER_NAME --shell /usr/sbin/nologin $USER_NAME
  usermod -p '*' $USER_NAME
  install -d -m 700 -o $USER_NAME -g $USER_NAME /var/lib/$USER_NAME/.ssh
  echo 'restrict,port-forwarding,permitopen=\"$L1\",permitopen=\"$L2\",permitlisten=\"$R1\",permitlisten=\"$R2\" $PUB' > /var/lib/$USER_NAME/.ssh/authorized_keys
  chown $USER_NAME:$USER_NAME /var/lib/$USER_NAME/.ssh/authorized_keys
  chmod 600 /var/lib/$USER_NAME/.ssh/authorized_keys"
# 上海的主机公钥经已核验的 SSH 连接取，不用 ssh-keyscan 临时信任。
HOSTKEY=$(command ssh "$B" "cat /etc/ssh/ssh_host_ed25519_key.pub" | cut -d' ' -f1,2)
command ssh "$A" "echo '$B_ADDR $HOSTKEY' > $DIR/known_hosts && chmod 644 $DIR/known_hosts"
# shellcheck disable=SC2087 # 单元文件在本机填好再传过去
command ssh "$A" "cat > /etc/systemd/system/fbif-contrib-tunnel.service" <<EOF
[Unit]
Description=Encrypted link between the customer-submission site and the layout tool on the internal tools server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER_NAME
Group=$USER_NAME
ExecStart=/usr/bin/ssh -NT -i $DIR/key -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$DIR/known_hosts -o ExitOnForwardFailure=yes -o ConnectTimeout=8 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -L $L1:$L1 -L $L2:$L2 -R $R1:$R1 -R $R2:$R2 $USER_NAME@$B_ADDR
Restart=always
RestartSec=5
CPUQuota=10%
MemoryMax=32M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
EOF

# 杭州的测试线入口端口要等排版工具停了才空出来；先停的人是切换步骤，这里只等。
command ssh "$A" "set -eu
  systemctl daemon-reload
  systemctl enable fbif-contrib-tunnel.service >/dev/null 2>&1
  systemctl restart fbif-contrib-tunnel.service
  for _ in \$(seq 1 15); do
    if ss -ltn | grep -q '$L1 ' && ss -ltn | grep -q '$L2 ' && [ \"\$(systemctl is-active fbif-contrib-tunnel)\" = active ]; then echo '通道已通：杭州 $CONTRIB_TEST_PORT、$CONTRIB_PROD_PORT → 上海排版工具，上海 $CONTRIB_TEST_STATUS_PORT、$CONTRIB_PROD_STATUS_PORT → 杭州投稿'; exit 0; fi
    sleep 1
  done
  systemctl status --no-pager fbif-contrib-tunnel.service | tail -5; exit 1"
command ssh "$B" "ss -ltn | grep -q '$R1 ' && ss -ltn | grep -q '$R2 ' && echo '上海这头的回报口 $CONTRIB_TEST_STATUS_PORT、$CONTRIB_PROD_STATUS_PORT 在听'"
