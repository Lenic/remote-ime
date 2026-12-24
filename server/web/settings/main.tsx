// 设置页的入口。

import { CSPProvider } from '@base-ui/react/csp-provider';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app.tsx';

// 画出来时会换掉 settings.html 里“没有加载完整”那一句。
// disableStyleElements：服务端的安全策略不许往页面里塞 <style>，Base UI 要的那一段写在 style.css 里
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CSPProvider disableStyleElements>
      <App />
    </CSPProvider>
  </StrictMode>,
);
