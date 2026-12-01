# Changelog

本项目的所有重要变更都会记录在此文件中。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [3.1.0] - 2026-12-01

### Added

- 支持 `#pragma geometry geom` 的语义高亮，沿用 `#pragma vertex vert` 对着色器阶段和入口函数名的着色规则

### Fixed

- 修复 `CGPROGRAM` 函数内无花括号的 `if` 语句体缩进错误
- 修复 `float a, b, c, d;` 这类局部变量声明的识别问题，每个变量均支持悬浮提示和定义跳转
- 修复 `UNITY_VERTEX_OUTPUT_STEREO` 在结构体内缺少高亮的问题，现按结构体字段着色

## [3.0.1] - 2026-11-28

### Changed

- 精简 VSIX 安装包，排除 TypeScript 源码、测试和开发配置，保留扩展及语言服务器所需的运行时依赖

### Fixed

- 更正变更日志中 3.0.0 的版本日期

## [3.0.0] - 2026-11-28

**升级提示：本版本移除了对 Compute Shader（`.compute`）文件的支持。**

### Added

- 支持独立 `.cg` 文件；ShaderLab 中的 `HLSLPROGRAM` / `HLSLINCLUDE` 和 `CGPROGRAM` / `CGINCLUDE` 代码段按各自语言解析，并支持折叠
- 文档大纲支持 `cbuffer` 和 `tbuffer` 声明；悬浮提示中的 Shader 代码支持语法高亮

### Changed

- 格式化、文档大纲、定义跳转、悬浮提示、自动补全和工作区符号搜索迁移至独立的 LSP 语言服务器
- ShaderLab、HLSL 和 CG 编辑器使用语义高亮，按主题区分 ShaderLab 属性、`#pragma` 指令和 Unity 声明宏
- 格式化按语法结构处理空格、缩进和换行，保留单行 `Tags` 块、结构体和行尾注释的位置

### Fixed

- 修复 `for` 循环头被拆行、条件编译缩进错误，以及选区格式化在空白选区和 CRLF 换行下的定位问题
- 修复跨 Pass 定义跳转和代码段配对错误，避免字符串或注释中的标记干扰代码段识别
- 修复 `#include` 路径编码导致的跳转问题，以及多行宏和条件编译中的符号解析错误
- 修复函数重载的悬浮提示、数组补全和局部变量作用域识别；修复同一声明中后续变量的类型推断
- 修复独立 `.hlsl` 文件解析结构体时崩溃、结构体字段名称与类型颠倒，以及纹理和 Buffer 在文档大纲中重复出现的问题

## [2.0.1] - 2026-02-15

### Added

- 引入 ESLint 代码检查
- 引入 GitHub Actions，自动执行 ESLint 检查、单元测试与打包

### Fixed

- 修复 `{}` 内为空时格式化逻辑异常
- 修复 `Properties{}` 内为空时其余代码的 tmLanguage 显示异常

## [2.0.0] - 2026-01-29

### Changed

- 重构项目，优化查询缓存等逻辑，为后续支持 HLSL 文件做准备（感谢 [LtyWK](mailto:liutongyunpro@outlook.com) 的贡献）

## [1.1.4] - 2025-12-28

### Added

- 函数悬浮提示增加 `frac` 与 `smoothstep`

### Fixed

- 修复行注释多出额外一层缩进
- 修复同时打开多个 shader 时，结构目录始终显示第一个打开的 shader

## [1.1.3] - 2025-12-16

### Added

- 内置函数悬浮提示增加 `clip` 与 `saturate`

### Fixed

- 修复函数定义的高亮显示错误（包括悬浮查看定义时的显示错误）

## [1.1.2] - 2025-11-02

### Changed

- 优化悬浮高亮显示

### Fixed

- 修复悬浮查看定义时显示内容不正确

## [1.1.0] - 2025-11-02

### Added

- 支持悬浮查看定义（参数、变量、结构体、方法）

### Fixed

- 修复格式化时 `{` 符号的换行逻辑处理错误

## [1.0.0] - 2025-09-30

### Fixed

- 修复 `{` 与后续内容在同一行时格式化出错

## [0.9.8] - 2025-09-18

### Fixed

- 修复 `{` 与后续内容在同一行时格式化出错

## [0.9.7] - 2025-06-21

### Fixed

- 修复文件行尾设置为 LF 时格式化出错

## [0.9.6] - 2025-01-05

### Added

- 增加部分内置函数的悬浮提示

### Fixed

- 修复上一行字符串包含 `if` / `else` 时，下一行产生多余缩进

## [0.9.4] - 2025-01-04

### Changed

- 优化格式化规则

### Fixed

- 修复函数定义包含多个参数时，除最后一个参数外其余参数显示异常
- 修复定义数组时未输入数组长度导致变量定义显示错误

## [0.9.3] - 2023-09-21

### Changed

- 优化 `{` 和 `}` 前后的格式化规则

## [0.9.2] - 2023-09-18

### Changed

- 重构 ShaderLab 语法高亮功能
- 双斜杠后的关键字不参与识别

## [0.9.1] - 2023-09-16

### Fixed

- 修复 `Properties` 中注释显示颜色异常
- 修复 `Properties` 中属性类型为 `2DArray` 时显示颜色异常

## [0.9.0] - 2023-09-16

### Changed

- 重构 ShaderLab 语法高亮功能

## [0.8.5] - 2023-09-15

### Changed

- 缩减插件安装包体积

### Fixed

- 修复注释后面的文字被错误格式化

## [0.8.4] - 2023-08-07

### Changed

- 识别文档符号（`Pass`、`SubShader` 等）时不区分大小写

## [0.8.1] - 2023-08-01

### Added

- 支持 HLSL 代码段定义

### Changed

- 优化识别文档符号功能

## [0.8.0] - 2023-07-26

### Added

- 新增设置项，可填写 Unity 安装位置
- 查找函数或变量定义时，自动从 Unity 内置 Shader 代码片段中查找并跳转到对应行

### Fixed

- 修复文件中存在多个 `CGPROGRAM` 或 `CGINCLUDE` 代码段时导致代码高亮失效
- 修复在 `CGPROGRAM` 中查看函数定义时，函数位于 `CGINCLUDE` 中则查找失败

## [0.7.2] - 2023-06-02

### Changed

- 优化语法高亮逻辑，使自定义结构体的引用方也可正常高亮

## [0.7.1] - 2023-06-01

### Added

- 支持跳转到定义、速览定义

## [0.7.0] - 2023-05-31

### Added

- 高亮显示
- 文件格式化
- 文档符号查找

[Unreleased]: https://github.com/ybwork-cn/vscode.shaderlab/compare/3.0.1...HEAD
[3.0.1]: https://github.com/ybwork-cn/vscode.shaderlab/compare/3.0.0...3.0.1
[3.0.0]: https://github.com/ybwork-cn/vscode.shaderlab/compare/2.0.1...3.0.0
[2.0.1]: https://github.com/ybwork-cn/vscode.shaderlab/compare/2.0.0...2.0.1
[2.0.0]: https://github.com/ybwork-cn/vscode.shaderlab/compare/1.1.4...2.0.0
[1.1.4]: https://github.com/ybwork-cn/vscode.shaderlab/compare/1.1.3...1.1.4
[1.1.3]: https://github.com/ybwork-cn/vscode.shaderlab/compare/1.1.2...1.1.3
[1.1.2]: https://github.com/ybwork-cn/vscode.shaderlab/compare/1.1.0...1.1.2
[1.1.0]: https://github.com/ybwork-cn/vscode.shaderlab/compare/1.0.0...1.1.0
[1.0.0]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.8...1.0.0
[0.9.8]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.7...0.9.8
[0.9.7]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.6...0.9.7
[0.9.6]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.4...0.9.6
[0.9.4]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.3...0.9.4
[0.9.3]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.2...0.9.3
[0.9.2]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.1...0.9.2
[0.9.1]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.9.0...0.9.1
[0.9.0]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.8.5...0.9.0
[0.8.5]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.8.4...0.8.5
[0.8.4]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.8.1...0.8.4
[0.8.1]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.8.0...0.8.1
[0.8.0]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.7.2...0.8.0
[0.7.2]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.7.1...0.7.2
[0.7.1]: https://github.com/ybwork-cn/vscode.shaderlab/compare/0.7.0...0.7.1
[0.7.0]: https://github.com/ybwork-cn/vscode.shaderlab/releases/tag/0.7.0
