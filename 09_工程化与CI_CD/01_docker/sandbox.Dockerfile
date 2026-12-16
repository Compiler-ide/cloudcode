# CloudCode 云端沙箱镜像（每个工作区一个常驻容器，exec 执行命令）
# 构建：docker build -f 09_工程化与CI_CD/01_docker/sandbox.Dockerfile -t cloudcode-sandbox:latest .
# 已预装：Python 3.13、Node 20、gcc/make（C）、git、常用 CLI；以非 root 用户运行。
FROM python:3.13-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update && apt-get install -y --no-install-recommends \
        bash git curl ca-certificates gcc g++ make \
        nodejs npm \
        ripgrep less nano procps \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 10001 sandbox && mkdir -p /workspace && chown -R sandbox:sandbox /workspace

USER sandbox
WORKDIR /workspace

# 由后端以 `sleep infinity` 启动并 exec 命令
CMD ["sleep", "infinity"]
