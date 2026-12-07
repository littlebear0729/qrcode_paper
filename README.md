# QR A4 Transfer

把一长串纯文本分块编码成二维码，按 A4 排版导出 PDF；反过来，上传 PDF 识别二维码并还原原文。所有处理都在浏览器本地完成，可直接部署为 Cloudflare Pages 静态站点。

## 功能

- **文本 → A4 PDF**
  - UTF-8 文本按字节分块，每块约 1200 / 1800 / 2200 B 可选。
  - 每块带 `序号/总数`、全文 CRC32、块 CRC32，扫描顺序打乱也能还原。
  - 自动在 2×2 / 3×3 / 4×4 中选择版式：优先减少页数，同时保证打印模块不小于约 0.28 mm。
  - A4 纵向、多页、页码、块号、校验值标注；PDF 可直接打印。
- **PDF → 文本**
  - 数字版 PDF、扫描件、拍照导出的 PDF 均可尝试识别。
  - `pdf.js` 渲染页面，`zxing-wasm` 识别二维码；低分辨率页面会自动提高渲染分辨率并尝试分块重扫。
  - 自动按块号拼接，校验块 CRC、全文长度、全文 CRC32；缺块、损坏、冲突会明确列出。
  - 支持一次上传包含多个文档的 PDF；支持复制全文、下载 `.txt`。

## 本地开发

需要 Node.js 22+ 或 Bun 1.2+。

```bash
bun install
bun run dev
```

打开终端提示的地址（默认 `http://localhost:5173`）。

生产构建与本地预览：

```bash
bun run check     # TypeScript 类型检查
bun run build     # 输出到 dist/
bun run preview
```

## 部署到 Cloudflare Pages

### Git 集成（推荐）

1. 把仓库推到 GitHub / GitLab。
2. Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git。
3. 构建设置：
   - **Framework preset**：`Vite`
   - **Build command**：`npm install && npm run build`
   - **Build output directory**：`dist`
   - **Node version**：22（环境变量 `NODE_VERSION=22`，或使用默认的现代 Node）
4. 不需要环境变量、后端服务或数据库。

Cloudflare Pages 构建环境也支持 Bun；若使用 Bun，可把 Build command 换成 `bun install && bun run build`，并在环境变量里指定 `BUN_VERSION`。

### 直接上传构建产物

```bash
bun run build
bunx wrangler pages deploy dist --project-name <your-project-name>
```

或使用 Dashboard 的 “Upload assets” 直接上传 `dist/`。

`public/_headers` 会为带哈希的静态资源设置长期缓存。

## 二维码数据格式

每个二维码的原始内容（UTF-8）为：

```text
QRA4|1|<docId>|<index>/<total>|<chunkCrc>|<chunk data>
```

- `docId`：`<全文 CRC32 的 8 位十六进制>-<全文 UTF-8 字节数的 36 进制>`
- `index`：从 1 开始；`total`：总块数
- `chunkCrc`：该块 UTF-8 字节的 CRC32
- `<chunk data>`：原文的 UTF-8 字节块，可能包含 `|`、换行等任意字符；解析时只按前 5 个 `|` 切分

解码器只接受 `QRA4|1|` 前缀，因此可以和其他二维码共存。

## 容量与版式

默认纠错级别为 **M**。单码理论字节容量（含头部约 40 B，实际可用略少）：

| 纠错 | 字节容量（版本 40） |
| --- | --- |
| L | ~2953 B |
| M | ~2331 B |
| Q | ~1663 B |
| H | ~1273 B |

如果选择 2200 B + Q，二维码会放不下，页面会直接提示“容量不足”，请减小分块或降低纠错级别。

自动版式按二维码模块数计算打印模块间距：

- 2×2：单码约 90 mm，最稳；
- 3×3：单码约 59 mm，日常推荐；
- 4×4：单码约 43 mm，省纸但模块可能小于 0.26 mm，打印后更难扫。

手动选 4×4 时，如果模块偏小，页面会给出黄色警告。

## 识别流程

1. 用 `pdf.js` 把每页渲染到约 2600 px 宽。
2. 用 `zxing-wasm` 开启 `tryHarder`、旋转、反色、降采样检测。
3. 若整页没有识别到二维码，则以约 3800 px 重渲染并开启去噪；仍未识别时，对页面四个重叠区域分别重扫。
4. 按 `docId` 分组，按序号重组；校验块 CRC、全文 CRC 和全文长度；UTF-8 严格解码。

## 限制

- 带密码的 PDF 不支持，请先解除密码。
- 上传 PDF 限制 120 MB。
- 单文档最多 9999 块。
- 二维码是黑白位图；文本越大，PDF 页数和文件体积越大。46 KB 文本约 3 页 A4、数 MB PDF。
- 扫描件识别效果取决于清晰度、光照、透视和打印质量；4×4 小码建议先试扫一两张再批量打印。

## 技术栈

- Vite + TypeScript + 原生 DOM
- `qrcode`：生成二维码矩阵
- `pdf-lib`：生成 A4 PDF
- `pdfjs-dist`：渲染上传的 PDF
- `zxing-wasm`：识别二维码

## 隐私

文本、PDF、生成的二维码全部在浏览器内处理，不上传到任何服务器。部署后也不需要后端。
