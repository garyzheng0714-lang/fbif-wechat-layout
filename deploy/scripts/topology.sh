# shellcheck shell=sh disable=SC2034
# 部署拓扑：主机、两个地址、本机端口、线上路径和配置版本只写在这里。
# deploy.yml、deploy/scripts/deploy-transaction.sh、deploy/contrib-tunnel-up.sh 都 source 它（deploy.yml 把它随 release 传上去）；
# systemd 单元、nginx 站点、Go 和渲染服务的默认值不能 source，由 tests/deploy-topology.test.mjs 对着这里查。
# 只写 NAME=value，值里只引用前面定义过的 ${NAME}；sh、bash 和那个测试都按这个格式读。

# 配置版本：env-schema.json、api.env、render.env、三个服务单元、Go 和渲染服务认的版本都要等于它。
CONFIG_SCHEMA_VERSION=1

# 上海内部工具服务器（排版工具、渲染服务、中台都在这台）。安全组只放行少数地址：CI 先登杭州的中转账号，再转过去。
LAYOUT_HOST=101.133.154.40
JUMP_HOST=121.40.214.5
JUMP_USER=fbif-layout-jump
# 本机 ~/.ssh/config 里的别名：上海这台、杭州主力服务器（客户投稿在杭州）。
LAYOUT_SSH=simba-hr-prod
CONTRIB_SSH=aliyun-prod-real

# 人用的界面（FBIF-工作台 的 work.fbif.com 站点先问登录中心，去掉 /layout 转给 Go）；Go 的 SITE_URL 就写它。
SITE_URL=https://work.fbif.com/layout
# 老域名：只留别的程序调的路径和公开的静态文件（deploy/nginx/fbifmp-layout.foodtalks.cn.nginx），其余 308 到人用的界面。
PROGRAM_ORIGIN=https://fbifmp-layout.foodtalks.cn

# 本机端口。9000 是另一个程序 wechat-api（公众号上传），不是排版工具。
API_PORT=9001
WECHAT_API_PORT=9000
RENDER_PORT=19096
LAYOUT_RENDER_PORT=19098
HUB_PORT=3199
# 客户投稿两条线（api/contrib_line.go）：本机入口和回报投稿状态的口，经 deploy/contrib-tunnel-up.sh 的通道接到杭州同号端口。
CONTRIB_TEST_PORT=9011
CONTRIB_PROD_PORT=9012
CONTRIB_TEST_STATUS_PORT=18230
CONTRIB_PROD_STATUS_PORT=18232

# 线上路径。publish.env 手工维护、部署不写；两份中台文件由中台本机代理写、部署只读。
PUBLIC_DIR=/var/www/wechat-layout
API_DIR=/var/www/api
PUBLISH_ENV=${API_DIR}/publish.env
RENDER_DIR=/var/www/render-service
RENDER_ENV=/var/www/render-service.env
HUB_LAYOUT_ENV=/etc/fbif-hub/env/layout.env
HUB_RENDER_ENV=/etc/fbif-hub/env/render.env
RELEASES_DIR=/var/www/.fbif-layout-releases
BACKUPS_DIR=/var/www/.fbif-layout-backups
HISTORY_DIR=/var/www/.fbif-layout-history
