/** 排版规则。哪些文件不归它管见 .prettierignore。 */
export default {
  singleQuote: true,
  printWidth: 120,
  // 不排模板字符串里的 HTML。设置页用 htm 写，它按“换行不算空格”处理，和 Prettier 的理解相反：
  // 重新折行会让中文句子中间多出空格，也会让“VS Code”变成“VSCode”。
  embeddedLanguageFormatting: 'off',
};
