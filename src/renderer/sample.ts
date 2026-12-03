export const sampleHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Hello, HTML Preview</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%232d624a'/%3E%3C/svg%3E">
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 48px 36px;
      min-height: 100vh; color: #203c35;
      background: #f4f7f3;
      font: 15px/1.7 system-ui, sans-serif;
    }
    main { max-width: 520px; margin: auto; }
    .mark {
      display: grid; place-items: center;
      width: 48px; height: 48px; border-radius: 14px;
      background: #dceadf; color: #2b6b50;
      font: 600 22px ui-monospace, monospace;
    }
    .eyebrow {
      margin-top: 28px; color: #617b6b;
      font-size: 11px; letter-spacing: 2px;
    }
    h1 { margin: 10px 0; font-size: 36px; letter-spacing: -1.5px; line-height: 1.2; }
    .intro { color: #6b7b72; margin-bottom: 30px; }
    .origin {
      border-block: 1px solid #d7e1d8;
      padding: 18px 0; margin: 24px 0;
    }
    .origin span { display: block; color: #7a8d80; font-size: 12px; }
    code { font: 14px/2 ui-monospace, monospace; }
    button {
      border: 0; border-radius: 7px; padding: 10px 18px;
      background: #2d624a; color: white;
      font: inherit; cursor: pointer;
    }
    button:hover { background: #224e3a; }
    #result { color: #4d7960; min-height: 26px; font-size: 13px; }
    .tip { margin-top: 35px; font-size: 12px; color: #8a978d; }
  </style>
</head>
<body>
  <main>
    <div class="mark">&lt;/&gt;</div>
    <p class="eyebrow">A LITTLE SPACE TO EXPERIMENT</p>
    <h1>Hello, HTML.</h1>
    <p class="intro">一段代码，一个真实的网址。<br>在左侧修改 HTML，让想法在这里呈现。</p>
    <div class="origin">
      <span>当前页面的 origin</span>
      <code id="origin"></code>
    </div>
    <button id="hello">试试页面交互 →</button>
    <p id="result"></p>
    <p class="tip">Ctrl + Enter 更新预览 · F12 打开开发者工具</p>
  </main>
  <script>
    document.querySelector('#origin').textContent = location.origin;
    document.querySelector('#hello').onclick = () => {
      document.querySelector('#result').textContent = 'JavaScript 正常运行，开始你的实验吧。';
      console.info('Hello from', location.href);
    };
    console.info('HTML Preview is ready.', location.origin);
  </script>
</body>
</html>
`
