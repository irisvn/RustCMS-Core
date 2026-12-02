# Bộ kit cho AI agent trong app và lệnh `rustcms dev` (v3, 2026-12-02)

Trạng thái: **phần A đang làm (2026-12-03, ADR 0047)**; phần B (`rustcms dev`, watch) để sau. Rút ra từ việc đọc Laravel for Rust 0.1.3
(`laravel/rust-framework`, `laravel/rust`), mục 1 và 5 của bài so sánh
(iris-brain `knowledge/laravel-for-rust.md`). Phần A và B độc lập: làm, review
và phát hành riêng.

Lịch sử:
- v2 → v3 sau Codex vòng 2 (ready after fixes):
  - Output extension đổi theo cả bộ, có journal để khôi phục khi lỗi.
  - Chỉ tự chạy khi script `build` đúng là `rustcms-build`.
  - Sau khi npm lỗi, build Rust chỉ để kiểm tra, không thay server.
  - Checksum riêng phần giữa marker.
  - Version lấy từ lockfile của workspace, theo nguồn thật của gói.
  - Viết lại mọi link nội bộ (kể cả `#anchor`) thành URL HTML có version.
  - Quy tắc secret đủ như repo (cả envelope).
  - Chỗ đặt `.rustcms/agents.json` và cách commit file đó.
  - Giai đoạn 1 không hỗ trợ `node_modules` được hoist.
- v1 → v2 sau Codex vòng 1 (needs redesign):
- Bỏ `--migrate` và bản tóm tắt worker/scheduler khỏi B; migration vẫn chỉ nhắc như `serve --watch`.
- npm tự động cần `build.js` ghi cả bộ output vào chỗ tạm rồi mới thay (tiên quyết), và một state machine theo dõi riêng nguồn extension với nguồn Rust.
- Kit chỉ quản lý đúng các đường dẫn đã cài, thay một file chỉ khi file đó chưa bị sửa (checksum như SDK).
- Version docs lấy theo app (`Cargo.lock`) chứ không theo CLI.
- Script xuất Markdown nằm trong `npm run build` (đúng `DOCS_OUT`/`DOCS_BASE`), dùng chung logic với `check-snippets.mjs`, có quy tắc viết lại link/ảnh.
- Kiểm lệnh bằng registry gộp của `docs:cli`; danh sách quy tắc bảo mật bắt buộc; context render không chứa secret.

## Phần A — Bộ kit cho AI agent

### Hiện trạng (đã kiểm trong code)

- `rustcms new` render `crates/rustcms-cli/templates/app` (`scaffold.rs:14`,
  `include_dir!`). Template chưa có `AGENTS.md`, `CLAUDE.md` hay skill. Context
  render có `APP_KEY` sinh sẵn (`scaffold.rs:52`).
- `rustcms docs` mở guide theo **version của CLI** (`guide.rs:24`), không đọc
  dependency của app. App có thể phụ thuộc git tag, path (checkout local) hoặc
  workspace (`scaffold.rs:32`); `upgrade` không sửa dependency kiểu path hoặc
  kế thừa (`upgrade.rs:141`).
- Guide không nhúng vào binary (quy định của repo). Mã mẫu import bằng
  `<<< @/…#region`; `docs/guide/scripts/check-snippets.mjs:19` đã có logic đọc
  region ngoài VitePress (194 import, chạy sạch).
- Guide build ra `.vitepress/dist` hoặc `DOCS_OUT` (`config.mts:30`); release
  build ra chỗ khác và upload đúng thư mục đó (`release.yml:89`);
  `test-prefixes.mjs:23` gọi VitePress trực tiếp cho các prefix root, `/v/X.Y.Z/`,
  `/dev/`.
- SDK có cơ chế checksum để biết file đã bị sửa chưa (`react.rs:26-29`).

### Mục tiêu

1. App có hướng dẫn cho agent về quy ước RustCMS để agent viết đúng ngay.
2. Agent đọc được guide đúng **version framework của app**, dạng Markdown.
3. Cài hoặc làm mới kit cho app cũ mà **không bao giờ** ghi đè phần người dùng sửa.

Ngoài phạm vi: nhúng guide vào binary, MCP server.

### A1. Xuất guide dạng Markdown (làm trước)

- `docs/guide/scripts/markdown.mjs`, chạy trong `npm run build` ngay sau
  VitePress, ghi vào **cùng thư mục output** (`DOCS_OUT` hoặc `.vitepress/dist`)
  và theo `DOCS_BASE`. `test-prefixes.mjs` gọi cả bước này.
- Tách logic đọc region của `check-snippets.mjs` thành module dùng chung; region
  thiếu thì build fail.
- Quy tắc chuyển đổi:
  - `<<< @/…#region [label]` → khối code có ngôn ngữ và nhãn file. Các ví dụ
    `<<<` nằm trong code fence được giữ nguyên.
  - Ảnh `/img/…` → URL tuyệt đối có prefix version.
  - **Mọi** link nội bộ (`x.md`, `x.md#a`, và `#a` trong cùng trang) → URL HTML
    chuẩn có version cộng anchor thật, tính theo đúng quy tắc tạo id của guide
    (`config.mts:17-43`: `{#id}` tường minh, slug của heading). File đứng một
    mình hay ghép lại thì link vẫn đúng. Bỏ cú pháp `{#id}` khỏi heading.
  - Trang chủ (nội dung nằm trong frontmatter `hero`/`features`) → sinh mục lục
    từ sidebar thay vì để rỗng.
  - Bỏ frontmatter VitePress còn lại.
- Sinh `md/<trang>.md` cho mỗi trang, `llms.txt` (mục lục theo sidebar: tiêu đề,
  mô tả một dòng, link `.md`) và `llms-full.txt` (các trang ghép theo sidebar,
  mỗi trang mở đầu bằng `# <tiêu đề>` và `Source: <URL>`).
- Chỉ dùng Node chuẩn, không thêm dependency.
- Version cũ (trước khi có bước này) không có `llms.txt`: kit nói rõ, rồi trỏ về
  HTML của version đó.

### A2. Kit trong app (giai đoạn 1: AGENTS.md; giai đoạn 2: skills)

- **Giai đoạn 1** (phát hành trước):
  - `AGENTS.md`: khoảng 150 dòng.
    - Layout, các lệnh `make:*` và cách chạy test.
    - Các **quy tắc bắt buộc**: deny by default; cột không khai báo thì không lộ
      ra; field rules và `scope()` kiểm ở server trên mọi đường đi; mỗi route
      API có `Access` riêng, kiểm trước khi đọc body; secret dùng `Encrypted<T>` với
      `seal`/`open` tường minh, không để plaintext **hoặc envelope** lọt vào
      `record()`, wire, log hay audit log; không nới CSP và không đánh
      dấu template là an toàn; việc định kỳ dùng `AppBuilder::schedule`; ghi
      quyền chỉ qua `RbacService`; dependency phải đủ hai tuần tuổi; migration
      dùng helper (chạy lại được trên MySQL).
    - Link docs theo version.
    - Phần do RustCMS quản lý nằm giữa `<!-- rustcms:agents:begin vX.Y.Z -->` và
      `<!-- rustcms:agents:end -->`.
  - `CLAUDE.md`: `@AGENTS.md` cộng phần ghi chú riêng.
- **Giai đoạn 2**: 6 skill `.claude/skills/rustcms-{resource,api,database,jobs,extension,upgrade}/SKILL.md`,
  mỗi skill khoảng 80 dòng, chủ yếu là link. Chỉ thêm một skill khi mã mẫu của
  nó đã được kiểm (xem Test).
- **Version của docs**:
  - Tìm lockfile như `upgrade` đang làm (`upgrade.rs:202`: lockfile của
    workspace nếu app nằm trong workspace), lấy gói `rustcms` mà app thật sự
    dùng, rồi phân loại theo **nguồn** trong lockfile:
    - git có tag phát hành → `/v/X.Y.Z/`;
    - git theo rev hoặc branch, hoặc path → `/dev/`, kèm cảnh báo;
    - RC → URL RC (Pages có đăng, `pages-publish.sh:82`).
    - Kế thừa từ workspace không có nghĩa là bản dev: kết luận theo nguồn đã resolve.
  - Không tìm được lockfile → dừng và hướng dẫn chạy `cargo generate-lockfile`.
  - **Lúc `rustcms new`** (render trước khi resolve, có thể không có lockfile,
    `scaffold.rs:59-62`): dùng version của chính CLI, vì app mới phụ thuộc tag của
    CLI. Riêng `--rustcms-path` hoặc tạo trong workspace thì dùng `/dev/`.
    `--no-fetch` và lỗi mạng không ảnh hưởng.
- **Context render không có secret**: struct riêng chỉ có tên app, version, URL
  docs. Test bảo đảm không có `APP_KEY`, credential hay link tới `docs/core`.

### A3. `rustcms agents` (cho app cũ và để làm mới kit)

- Danh sách **đúng các đường dẫn** do kit quản lý (`AGENTS.md`, `CLAUDE.md` và
  các skill đã phát hành), không dựa vào tiền tố tên.
- Ghi checksum vào `<thư mục gốc của app>/.rustcms/agents.json`:
  - Nội dung ổn định (khoá sắp xếp, không có giờ). Guide dặn **commit** cùng kit.
  - Với `AGENTS.md`, chỉ checksum **phần giữa marker**: sửa bên ngoài marker
    vẫn làm mới được. Các file khác checksum cả file.
- Khi làm mới, chỉ thay phần hoặc file chưa bị sửa từ lúc cài. Phần đã sửa
  được giữ nguyên và báo xung đột (`--force` mới thay, sau khi in diff).
- `agents.json` thiếu hoặc hỏng → coi mọi file đã có là xung đột (chỉ tạo file
  còn thiếu), in cách sửa.
- `AGENTS.md`:
  - Có đúng một cặp marker theo đúng thứ tự → thay phần giữa hai marker.
  - Có marker trùng, thiếu hoặc đảo → từ chối, nói lý do và không sửa.
  - Không có marker → bỏ qua file này, in hướng dẫn thêm marker; các file khác
    vẫn được xử lý.
- `CLAUDE.md` đã có: giữ nguyên. Chỉ thêm dòng `@AGENTS.md` khi chưa có, và nói ra.
- Chạy lại lần hai không đổi gì (idempotent). `--dry-run` chỉ in, không ghi.
- `rustcms upgrade` chỉ gợi ý chạy `rustcms agents` khi version trong marker cũ
  hơn version của app.

## Phần B — `rustcms dev` (giai đoạn 1: tự build extension)

### Hiện trạng (đã kiểm trong code)

- `serve --watch` (`watch.rs`): build trong khi server cũ vẫn chạy, thay server,
  dọn tiến trình con khi Ctrl-C. Chỉ Unix (`watch.rs:76`).
- `serve` đã chạy queue worker và scheduler cùng tiến trình (`app.rs:435`,
  `queues.md:123`): không cần lệnh worker riêng.
- Đợt thay đổi **chỉ** gồm nguồn extension → chỉ in nhắc (`watch.rs:595`). Đợt
  thay đổi lẫn cả hai (ví dụ `make:page --react` sinh cả TSX lẫn đăng ký Rust,
  `make.rs:268`) → build Rust với bundle cũ.
- `build.js` xoá CSS trước khi build (`:31`), ghi từng entry một, rồi xoá output
  cũ và cập nhật manifest (`:43`, `:51`). Một entry lỗi giữa chừng có thể để lại
  bộ output nửa cũ nửa mới. Manifest ghi tên file output, không ghi fingerprint
  của nguồn.
- Lúc setup extension lần đầu thì chạy `npm install`, các lần sau `npm ci`
  (`make.rs:318`, `react.rs:65`).
- `build()` dọn các tiến trình còn sót trong group sau khi tiến trình chính kết
  thúc (`watch.rs:416`); `finish()` thì không (`watch.rs:365`).

### Tiên quyết: `build.js` ghi cả bộ output một lần

- Build mọi entry vào `resources/admin/.build/next/{js,css}`. Chép sang các
  output viết tay (không có trong manifest cũ), để chúng giữ nguyên.
- Đổi sang bộ mới theo một **giao thức có journal**:
  1. ghi `.build/journal` (`swapping`);
  2. đổi tên `js` và `css` hiện tại thành `.build/prev/{js,css}`;
  3. đổi tên `.build/next/{js,css}` thành `js` và `css`;
  4. ghi manifest;
  5. xoá journal và `.build/prev`.
  Mỗi bước là đổi tên cả thư mục trên cùng filesystem.
- Lỗi ở bất kỳ bước nào, hoặc lần chạy sau thấy journal còn sót → khôi phục từ
  `.build/prev` rồi mới làm việc khác. `rustcms dev` cũng không cho `cargo build`
  đọc output khi còn journal.
- Lỗi trước bước 2 thì xoá `.build/next`, output cũ không bị đụng tới.
- `.build/` nằm trong `.gitignore` của template.
- Sửa ở bản gốc `admin-ui/sdk`, chép sang template và demo (`just generated`
  kiểm). Cơ chế checksum của SDK (`react.rs`) báo cho app nào có SDK cũ hoặc đã
  sửa: `dev` khi đó chỉ nhắc như `serve --watch`, không tự chạy npm.

### Thiết kế

- `rustcms dev [--no-extensions] [-- <tham số của serve>]`: dùng lại pipeline
  của `watch.rs` (cờ trong `Options`); `serve --watch` giữ nguyên hành vi. Chỉ
  Unix, trên nền khác thì báo lỗi rõ.
- **State machine**:
  - Theo dõi riêng hai trạng thái: nguồn extension có đổi chưa, nguồn Rust/config có đổi chưa.
  - Nguồn extension có đổi (kể cả khi đổi lẫn với Rust) → chạy `npm run build`, lưu snapshot của nguồn trước khi chạy.
  - Trong lúc npm chạy: bỏ qua `resources/admin/{js,css}`. Nguồn đổi tiếp thì đánh dấu, npm xong chạy lại một lần.
  - npm thành công và nguồn không đổi thêm → quét lại. Bundle mới cùng mọi thay đổi Rust đang chờ gộp thành một lần `cargo build`, rồi thay server.
  - npm lỗi → in lỗi, giữ server cũ và output cũ (nhờ bước tiên quyết). Từ lúc đó, các thay đổi Rust chỉ được `cargo build` để **kiểm tra lỗi**, không thay server, để không chạy code Rust mới với bundle cũ. Lần npm thành công kế tiếp mới build và thay server một lần, với mọi thay đổi đang chờ.
- **Tiến trình**: npm chạy trong process group riêng, quản lý theo kiểu
  `build()` (dọn các tiến trình còn sót kể cả khi npm thành công). Ctrl-C hoặc
  SIGTERM dừng npm; sau khi bị ngắt thì không restart server.
- **Khi nào tự build**: có `resources/admin/package.json` mà script `build`
  **đúng bằng** `rustcms-build`, SDK chưa bị sửa (checksum như `react.rs`), có
  lệnh `npm`, có `resources/admin/node_modules` với
  `node_modules/.bin/rustcms-build`. Script build tuỳ biến hoặc `node_modules`
  được hoist lên workspace npm → không tự chạy (giai đoạn 1), chỉ nhắc như
  `serve --watch`. Thiếu thứ gì thì in đúng lệnh cần chạy (`npm install` nếu chưa có
  lockfile, `npm ci` nếu có) một lần, rồi quay về hành vi nhắc. App không có
  `resources/admin` → `dev` chạy như `serve --watch`.
- **Lúc khởi động**: build extension một lần nếu thiếu output, hoặc fingerprint
  nội dung nguồn (lưu trong `target/rustcms-dev/`) khác lần build trước. Không
  dựa vào mtime.
- **Migration**: giữ như `serve --watch` (nhắc `rustcms migrate` khi
  `src/database/migrations` đổi). Thêm nhắc khi `Cargo.lock` hoặc `config/`
  đổi, vì một bản nâng framework có thể kéo theo migration.

### Để sau (cần thiết kế riêng)

- `--migrate` tự động: phải dừng server, worker và scheduler trước; xử lý migrate
  lỗi giữa chừng (DDL MySQL commit từng lệnh, ADR 0010); kiểm `Environment::Local`
  **trong chính tiến trình migrate** (sửa Core) chứ không kiểm ở watcher; output
  `migrate:status` cho máy đọc (`--json`, có các trạng thái `Newer` và lỗi).
- Dòng tóm tắt (URL admin, số worker, scheduler): cần app cung cấp metadata.
- Windows.

## Test

**A1:** fixture trong `test-checks.mjs`, gồm:
- import đã resolve hết, region thiếu thì fail;
- `<<<` nằm trong code fence được giữ nguyên;
- link và ảnh thành URL tuyệt đối đúng prefix; link `#anchor` trong cùng trang trỏ đúng trang gốc sau khi ghép;
- heading có `{#id}` tường minh (ví dụ `Quick start {#creating-one}`) và heading trùng tên ở các trang khác nhau trỏ đúng anchor;
- trang chủ không rỗng;
- `llms.txt` đủ các trang của sidebar.

`test-prefixes.mjs` kiểm `llms.txt` và một trang `md/` lồng nhau ở root, `/v/X.Y.Z/`, `/dev/` và RC.

**A2/A3** (unit trong `rustcms-cli`):
- Template có kit; frontmatter của skill hợp lệ.
- Context không có secret.
- Version suy ra đúng từ `Cargo.lock` cho các trường hợp tag, path, workspace, git không tag, RC, thiếu lock.
- Mọi lệnh nhắc trong kit có trong **registry gộp** của `docs:cli` (CLI + Core + queue + crypto + schedule + auth + admin, `main.rs:237`), kể cả các cờ khi kiểm được.
- Mọi link guide trỏ tới trang và anchor có thật.
- Kit có đủ các quy tắc bắt buộc đã liệt kê.
- `agents`:
  - tạo mới;
  - chạy lại không đổi gì;
  - file đã sửa được giữ và báo xung đột;
  - `--force` mới thay;
  - marker trùng, thiếu, đảo thì từ chối;
  - không có marker thì bỏ qua;
  - `CLAUDE.md` có sẵn được giữ;
  - `--dry-run` không ghi gì;
  - sửa ngoài marker vẫn làm mới được, sửa trong marker thì báo xung đột;
  - `agents.json` thiếu hoặc hỏng → không ghi đè;
  - clone mới (đã commit `agents.json`) rồi làm mới → đúng như ở máy cũ.
- Version: app trong workspace dùng lockfile của workspace; kế thừa từ workspace mà trỏ tới tag phát hành → `/v/X.Y.Z/`; `rustcms new` có `--no-fetch` hoặc `--rustcms-path`.
- Kit có đủ quy tắc secret (cả plaintext lẫn envelope, cả `record()`).
- Mã mẫu trong skill (giai đoạn 2) lấy từ code đã biên dịch (`examples/demo` hoặc app trong `test-cli`) bằng region, không viết tay.
- `just test-cli`: app mới có kit, vẫn build và test pass.

**Tiên quyết `build.js`** (test Node trong `admin-ui`):
- một entry lỗi giữa chừng → output cũ còn nguyên;
- tiêm lỗi ở từng bước đổi tên, ghi manifest, xoá `prev` → lần chạy sau khôi phục đúng bộ cũ hoặc hoàn tất bộ mới, không bao giờ để lại bộ lẫn lộn;
- thành công → output không còn trong manifest bị xoá; output viết tay giữ nguyên;
- bị dừng → không còn `.build/next`.

**B** (unit kiểu test hiện có của `watch.rs`, cộng integration trên Unix với một extension giả có script `build` ghi file):
- đợt thay đổi lẫn extension và Rust → npm chạy trước, rồi một lần build;
- nguồn đổi trong lúc npm chạy → npm chạy lại;
- npm lỗi → server (đúng PID) và output cũ giữ nguyên; thay đổi Rust sau đó chỉ được build để kiểm tra, server không bị thay cho tới lần npm thành công;
- script `build` tuỳ biến ghi một output rồi lỗi → `dev` không tự chạy script đó (chỉ nhắc);
- tiến trình con của npm còn sót sau khi npm thành công hoặc lỗi → bị dọn;
- SIGTERM khi npm đang chạy → không restart;
- thiếu npm, thiếu `node_modules` hoặc thiếu lockfile → in đúng lệnh cần chạy;
- fingerprint lúc khởi động;
- `serve --watch` không đổi hành vi.

## Docs

- **Guide:**
  - Trang mới `getting-started/ai-agents.md`: kit, `rustcms agents`, `llms.txt`, viết thêm ở ngoài marker, xung đột. Thêm vào sidebar.
  - `installation.md` và `directory-structure`: thêm các file của kit.
  - Mục `serve --watch` trong `basics/console.md` và `installation.md`: thêm `rustcms dev` và bảng "đổi gì → điều gì xảy ra".
  - `react-pages.md`: build giờ ghi cả bộ output một lần.
  - `reference/cli.md`: sinh lại.
  - Ảnh: terminal thì dùng khối text.
- **Core:**
  - ADR mới cho kit: nội dung, marker, checksum, version theo app, vì sao dùng `llms.txt` thay vì nhúng guide vào binary.
  - Cập nhật `serve-watch.md`: npm tự động đã có ở `dev`.
  - CLAUDE.md của repo: đổi quy ước hoặc lệnh thì cập nhật kit; checklist release thêm mục kit và `llms.txt`.
  - CHANGELOG.
- **Examples:** `examples/demo` và `examples/lms` chạy `rustcms agents` để làm mẫu.

## Thứ tự làm

1. A1 (xuất Markdown) → A2 giai đoạn 1 (AGENTS.md, CLAUDE.md) → A3. Phát hành.
2. Tiên quyết `build.js` → B. Phát hành.
3. A2 giai đoạn 2 (skills, khi có mã mẫu đã kiểm).
4. `--migrate` và dòng tóm tắt: plan riêng.

Mỗi bước: Codex review code, CI qua draft PR.
