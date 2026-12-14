# ProKeeper Platform 宿主机 Nginx 统一网关入口（由 pkctl 自动生成/维护）
# 默认部署目录：{{DEPLOY_ROOT}}

map $http_upgrade $pk_connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen {{GATEWAY_PORT}};
    listen [::]:{{GATEWAY_PORT}};
    server_name _;

    root {{DEPLOY_ROOT}}/apps/frontend/prokeeper-platform-ui/current;
    index index.html;
    charset utf-8;
    client_max_body_size 100m;

    access_log {{DEPLOY_ROOT}}/logs/nginx/access.log;
    error_log  {{DEPLOY_ROOT}}/logs/nginx/error.log warn;

    # 统一网关健康检查端点
    location = /health {
        access_log off;
        default_type text/plain;
        return 200 'ok\n';
    }

    # 自动包含各后端 API 反向代理规则与 Socket.IO 转发规则
    include {{DEPLOY_ROOT}}/shared/nginx/api.d/*.conf;

    # 自动包含各微前端子应用及扩展静态站点的子路径映射规则
    include {{DEPLOY_ROOT}}/shared/nginx/apps.d/*.conf;

    # 主壳静态资源长期缓存
    location ~* \.(?:js|css|png|jpg|jpeg|gif|svg|ico|woff2?|glb|gltf|bin)$ {
        try_files $uri =404;
        expires 7d;
        add_header Cache-Control "public, immutable";
    }

    # qiankun 主壳 History 路由回退
    location / {
        try_files $uri $uri/ /index.html;
        add_header Cache-Control "no-cache";
    }
}
