# video-canvas

用 [HTML-in-Canvas](https://github.com/WICG/html-in-canvas) 渲染的无限画布。节点仍是普通的 React / HTML，由浏览器光栅化进 WebGL 纹理图集；平移和缩放时只更新 uniform 并重绘四边形。

交互参考了 [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas)，代码为独立实现。

## 运行

```bash
npm install
npm run dev        # http://localhost:12000
```

建议使用 Chrome 157 或更高版本，HTML-in-Canvas 默认开启。Chrome 156 需要在 `chrome://flags/#canvas-draw-element` 中设为 Enabled 并重启浏览器。已在 Chrome 156 至 162 上验证。不支持时自动降级为 DOM 渲染，左下角会显示当前后端。

URL 参数：`?backend=webgpu` 使用 WebGPU 渲染（默认是 WebGL，不可用时退回 WebGL），`?backend=dom` 强制使用 DOM 渲染，`?stress=2000` 生成压力测试文档（不会保存）。

## 操作

| 操作 | 方式 |
| --- | --- |
| 平移 | 拖动空白处、按住空格拖动、鼠标中键拖动 |
| 缩放 | 滚轮、触控板捏合 |
| 框选 / 多选 | Ctrl / Cmd + 拖动空白处 / Shift 或 Ctrl + 点击 |
| 新建、编辑文本 | 双击空白处、双击文本节点 |
| 导入图片、视频 | 拖入、粘贴，或使用工具栏按钮 |
| 连线 | 从节点两侧的圆点拖到另一个节点 |
| 复制、粘贴、再制 | Ctrl / Cmd + C、V、D |
| 撤销 / 重做 | Ctrl / Cmd + Z / Shift + Z |
| 适应画布 | Shift + 1 |

左上角的菜单用于新建、切换、重命名、删除、导入和导出画布。导出的 `.vcanvas` 文件包含画布里的图片和视频，导入时总是新建一个画布。

工具栏的“素材库”列出所有画布共用的图片和视频，可以搜索、筛选、重命名，点击或拖动即可添加到画布。导入画布的图片和视频会自动进入素材库，从画布中删除后仍会保留；正在使用的素材不能删除。

画布和媒体保存在浏览器的 IndexedDB 中，清除网站数据会一并删除，重要内容请导出备份。

## 测试

```bash
npm test                          # 单元测试
npm run test:e2e                  # 真实 Chromium，覆盖 WebGL、WebGPU 和 DOM
npm run bench                     # 对比三种后端，加 -- --headed 使用真实 GPU
```

`bench` 的其他参数：`--uncapped` 尽量解除刷新率限制，`--nodes=200,1000` 指定节点数，`--software` 在没有 GPU 的机器上启用 WebGPU。`--videos=4,9,16` 改为测试多个视频同时播放（只对比 DOM 和 WebGL），可用 `--file=视频路径` 换成自己的视频。

`bench` 在 Windows 和 macOS 上默认使用已安装的 Chrome。其他情况默认使用 `/usr/bin/chromium`，可用 `CHROMIUM_PATH` 指定路径。

性能取决于 GPU。没有 GPU 时，WebGL 由 CPU 模拟，Canvas 后端会比 DOM 慢。
