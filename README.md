# 征服城邦 · 联机版

一个类似「征服城邦」的实时多人对战网页游戏。服务端权威、浏览器 Canvas 渲染、WebSocket 实时同步。

## 如何运行

```bash
# 1. 安装依赖（只需一次）
pnpm install            # 或 npm install

# 2. 启动服务
node server.js          # 默认端口 3000
```

启动后：

- 本机打开 `http://127.0.0.1:3000`
- 局域网联机：把控制台打印的 `局域网访问` 地址（如 `http://192.168.x.x:3000`）发给朋友

## 玩法

1. 打开页面，输入昵称，点「创建房间」，得到一个 4 位房间号。
2. 朋友点「加入房间」输入该房间号；房主点「开始游戏」（至少 2 人）。
3. 每块领土持续增长兵力（上限 99），中立领土不增长。
4. **按住**己方领土**拖向相邻领土，松手即派兵**（一次性派出约一半兵力）。
   - 松手后再次点击该领土不会重复派兵。
   - 可以向自己的领土派兵增援。
5. 派出的军队各自独立，途中相遇**不会互相抵消**，只在到达目的地后结算。
6. 占领**全部领土**的玩家获胜，一局结束后自动重开。

## 发布到网上（公网部署）

本地联机只能同一局域网访问；要让任何人通过互联网玩，把项目部署到免费云平台即可（代码已就绪，客户端会自动改用 `wss://` 连接）。

**推荐：Render（免费、原生支持 WebSocket）**

1. 把 `conquer-game` 整个文件夹上传到 GitHub 仓库（公开或私有都行）。
2. 打开 [render.com](https://render.com) 注册登录 → **New → Web Service** → 连接你的 GitHub 仓库。
3. Render 会自动识别仓库里的 `Dockerfile`；若没有，手动指定：
   - Runtime：**Docker**
   - 其余保持默认
4. 点 **Deploy**，几分钟后得到永久地址，例如 `https://xxx.onrender.com`，发给朋友即可。

> 提示：Render 免费版 15 分钟无访问会休眠，下次访问约需 50 秒冷启动。想要常驻可升级付费，或用 Railway / Fly.io（同样支持本项目的 Dockerfile）。

## 文件结构

```
conquer-game/
├── server.js          # 服务端：房间管理、地图、战斗逻辑、WebSocket
├── package.json
├── Dockerfile         # 云平台部署用
├── render.yaml        # Render 一键部署蓝图
├── test.js            # 端到端自测（可选）
└── public/
    ├── index.html
    ├── style.css
    └── client.js      # 客户端：Canvas 渲染 + 拖拽派兵交互
```

## 可调参数（server.js 顶部）

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `GROWTH_PER_SEC` | 每秒增长兵力 | 1 |
| `TROOP_CAP` | 兵力上限 | 99 |
| `DISPATCH_FRACTION` | 派兵比例 | 0.5 |
| `ARMY_SPEED` | 军队移速（像素/秒） | 100 |
| `RADIUS` | 地图半径（决定领土数量，3 → 37 块） | 3 |
| `MAX_PLAYERS` | 房间最大人数 | 6 |
