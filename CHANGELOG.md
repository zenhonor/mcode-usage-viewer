# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-01

### Changed

- 更新检查与安装改走 `api.github.com` 的 Release 接口：先取 release 对象，再按资产 id 下载 `version.json` / `update.json`。`github.com` 连不上、但 API 可达的网络（例如部分国内网络）现在也能检查与安装。

### Added

- 新增 `rate-limited` 原因：GitHub 接口限流时提示「GitHub 接口限流，稍后再试」，不再笼统报网络错误。

## [0.2.0] - 2026-11-30

### Added

- 版本管理与自动更新：详情页显示当前版本与已安装版本，查询 GitHub Releases 最新版，用户确认后安装。
- 安装前自动备份，写入失败自动恢复；详情页提供一键回滚。
- 状态条在有新版或待重启时显示一个提示标签。
- `install.json` 安装标记：安装脚本写入，开发预览不参与自动更新。

### Fixed

- `serverInfo.version` 改为读取 `plugin.json`，不再停留在 0.1.0。
- 状态条误报「待重启」：运行版本改以服务进程启动时读到的清单版本为准，宿主注入的 `ctx.plugin.version` 只作兜底；版本比较先去掉 `v` 前缀与空白，非版本号的值不再触发提示。
