# 接收私有反馈

客户端不要求用户登录。用户点击上传后，报告和可选的补充说明经 Cloudflare Worker 写入私有 GitHub 仓库的 Issues。GitHub 返回创建成功后客户端显示已收到。修复说明放进 docs/releases 对应版本的公告。

1. 在 GitHub 单独创建私有仓库，例如 kotobun-feedback，启用 Issues。只给处理反馈的维护者访问权限。请勿把这个仓库改为公开。
2. 创建只授权该仓库的 fine-grained token，给 Issues 读写权限并保留 Metadata 读取权限。仅在接收端使用。把仓库标识（所有者/仓库名）填入 wrangler.jsonc 的 FEEDBACK_REPO。
3. 在本目录用 Wrangler 登录并部署。首次部署需要为 Cloudflare 账号选择一个可用的 workers.dev 子域名。已部署的项目可以直接更新密钥，无需重新注册子域名。请在对应 Worker 的「设置 → 变量和机密」中添加类型为 Secret 的 `GITHUB_TOKEN`，粘贴令牌并部署。也可以在本机执行 `npx.cmd wrangler@4 secret put GITHUB_TOKEN`，按提示输入令牌。请勿将令牌写在命令参数、仓库或客户端配置中。
4. 在项目 [配置文件](../build/feedback.json) 中设置 endpoint，格式为 `https://你的域名/feedback`。只填接口地址，不填令牌。重新打包后，在隔离配置中生成测试报告，核对仓库收到一条记录、客户端显示已收到。
5. 服务依赖配置中的 REPORT_LIMIT 和 RECEIPTS 绑定。后者使用 Cloudflare Durable Objects 的 SQLite 存储，首次部署时会创建。服务只接受不超过 16 KiB 的请求，来源地址仅用于限流。补充说明由用户输入，请按需清理私有仓库中的历史记录。

同一次运行内重试上一次请求且内容未变时，客户端沿用同一个随机提交编号。接收端按编号和内容的摘要保存提交状态，24 小时后清理。GitHub 已确认的请求直接返回成功。上次提交结果未知时，在仓库最新 100 条记录中核对隐藏标记，找不到时返回 202，客户端仍允许手动核对。只有在 GitHub 确认拒绝写入后重试才会重新发起写入。重新生成内容、重启应用或回执过期可能产生新记录。报告正文只提交给接收端和私有 GitHub 仓库，回执中不保存正文。

## 部署和验证

首次部署时，在本目录运行以下命令。登录使用 Cloudflare 的浏览器授权。最后一条命令会将服务部署到当前账号。

```powershell
npx.cmd wrangler@4 login --scopes account:read user:read workers_scripts:write --use-keyring
npx.cmd wrangler@4 deploy --dry-run
npx.cmd wrangler@4 deploy
```

当前项目的 Worker 名为 `kotobun-feedback`。在本目录运行 `npx.cmd wrangler@4 secret list` 可以核对密钥名称。令牌到期前，生成同范围的新令牌，更新同名 Secret，部署并验证后撤销旧令牌。客户端只保存接口地址，无需因轮换密钥重新发版。

从项目根目录执行 `node --test feedback/worker.test.mjs` 和 `npm.cmd test -- tests/feedback.test.ts` 检查两端逻辑。构建后执行 `node tests/smoke-diagnostics.cjs` 检查桌面界面。以上测试拦截上传请求，不会向 GitHub 写入记录。

客户端使用 Electron 的系统网络设置，上传时不带会话 Cookie。用浏览器打开配置中的 `/feedback` 地址会发送 GET，预期 HTTP 405。向该地址提交空 JSON 对象时，未配置密钥或绑定会返回 503，已加载配置且通过限流时会返回 400。上述检查只验证服务响应，无法证明 GitHub 令牌有效。


首次写入成功会返回 `201 created`，相同内容再次提交返回 `201 replayed`，补查确认返回 `201 recovered`。这些标记位于 `X-Feedback-Status` 响应头。用测试编号前八位在私有仓库的 Issues 中搜索，可核对记录。浏览器网络和直连可能不同，发布前请在目标用户的网络环境测试 workers.dev 可达性。
