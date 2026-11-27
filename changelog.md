# Changelog

本项目的所有重要变更都会记录在此文件中。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added

- 新增基于 LSP 的语言服务器，格式化、语法高亮、文档结构等能力迁移至独立进程
- 新增代码段语言归属模型：`HLSLPROGRAM` / `HLSLINCLUDE` 按 hlsl 解析，`CGPROGRAM` / `CGINCLUDE` 按 cg 解析
- 代码段起止标记在语义标记与文档结构中标注语言归属，并支持折叠
- 新增对 `.cg` 文件的语言支持
- 新增词法分析器，字符串、注释、数字、运算符、预处理指令均按字符扫描产出 token
- 新增独立的空格规则与缩进计算模块，空格与换行由 token 关系与括号结构推导
- 定义跳转、悬浮提示、自动补全、`#include` 跳转、工作区符号搜索改由语言服务器提供

### Changed

- 重构格式化逻辑：改为「词法分析 + 语法结构驱动」，不再对每行文本连续套用正则替换
- 文档符号解析（结构体、函数、变量、cbuffer、Properties 属性、`#define` 宏、纹理、Buffer）改为基于 token 解析
- 代码段识别改用 token，不再受字符串或注释中同名文本干扰
- ShaderLab、HLSL 和 CG 使用解析驱动的语义高亮，移除 TextMate 语法文件。

### Removed

- 移除格式化链路中的正则替换，以及封装正则替换的工具模块

### Fixed

- 修复 `for (int i = 0; i < 2; i++)` 的循环头被错误拆成多行
- 修复运算符两侧空格不一致（如 `1 + 2*3`、`a+b`、`float f=-a`）
- 修复 `Tags { ... }` 花括号被错误拆行
- 修复单行块（如 `struct A { float4 v; };`）被错误拆行
- 修复行尾注释被拆到下一行
- 修复独立 `.hlsl` 文件中存在 `struct` 时文档符号解析崩溃
- 修复结构体字段的名称与类型颠倒
- 修复 `.hlsl` 纹理 / Buffer 声明产生重复符号
- 修复多变量声明（如 `float4 a, b;`）中后续变量无法推断类型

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

[Unreleased]: https://github.com/ybwork-cn/vscode.shaderlab/compare/2.0.1...HEAD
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
