# Concierge

给 Coopanion 桌宠的聚合工具箱。第一版是「记忆与知识库」：一份全局记忆、一个知识库，整个 Coopanion 共用，不分会话。

- **记忆**：一句话一条，记关于你的事实或偏好。
- **知识库**：存整份文档或资料，按关键词查。
- **只存本机**：数据放在 Coopanion 数据目录下，自己的文件自己管，不读 dsh-concierge，也不动 Coopanion 自带的画像和笔记。
- 没有 embedding，没有自动记忆，不做多库切换。

## 给 Coo 的三个工具

| 工具 | 作用 |
|---|---|
| `concierge_search` | 在记忆和知识库里按关键词查一查 |
| `concierge_remember` | 记下一条关于用户的事实或偏好 |
| `concierge_add_knowledge` | 把一份完整资料存进知识库 |

## 面板

World 扩展 → Concierge → 「记忆与知识库」一页：加、改、删、搜记忆和资料。数据在「数据」页签里可以单独清除。

## 安装

在 Coopanion 的「World 扩展 → 扩展市场 → 手动安装」里填包名 `cortico-world-concierge`，或者在扩展市场里搜索 Concierge。

本地开发时用「手动安装 → 从本机目录安装」选择本目录，修改后重启进程加载新代码。

## 开发

```bash
npm install
npm test
npm run typecheck
npm run describe
```

契约版本：`cortico.api` 6。入口在 `src/definition.ts`，面板在 `web/client.js`。

## 边界

纯本地。不发网络请求，不读 Coopanion 工作区和 Coopanion 自带记忆，不调用任何外部服务。数据文件：

- `concierge-memory.json`
- `concierge-knowledge.json`

## 许可证

MIT
