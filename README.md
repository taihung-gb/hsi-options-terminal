# HSI Options Quantitative Terminal（HKEX 恒指期權盤後量化終端）

同時支援 **GitHub Pages（自動每日更新＋手動觸發）** 與 **本機 Python 伺服器**。零第三方套件依賴、零假數據。

## 快速部署至 GitHub Pages
1. 在 GitHub 建立新倉庫（例如 `hsi-options-terminal`，設為 Public 即可免費啟用 GitHub Pages）。
2. 將本專案全部檔案（含隱藏資料夾 `.github/workflows/daily_hkex_fetch.yml`）上傳至 `main` 分支根目錄。
3. 到倉庫 **Settings → Actions → General → Workflow permissions**，揀選 **Read and write permissions** 並按 Save。
4. 到倉庫 **Settings → Pages → Build and deployment**：Source 選 **Deploy from a branch**，Branch 選 **main**、資料夾選 **/ (root)**，按 Save。
5. 到倉庫 **Actions → Daily HKEX HSI Options Fetch (19:00 HKT) → Run workflow**，`backfill` 選 **true**，即刻自動回填最近 20 個香港交易日真實 HKEX 報告並發佈網站。
6. 往後逢香港交易日星期一至五 **19:00 HKT** 自動抓取；隨時亦可到 Actions 按 Run workflow，或在網頁按「⚙️ GitHub 更新」一鍵觸發，或按「📤 上傳／匯入」直接於瀏覽器貼上 HKEX 原文／CSV／JSON。

## 本機執行
```bash
python server.py --port 8765
```
打開 `http://127.0.0.1:8765`。
