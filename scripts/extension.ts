import * as path from 'path';
import * as vscode from 'vscode';
import {
    LanguageClient,
    LanguageClientOptions,
    ServerOptions,
    TransportKind,
} from 'vscode-languageclient/node';

let client: LanguageClient | undefined;

/**
 * 注册格式化命令（走 LSP 格式化流程）
 */
const registerFormatCommand = (context: vscode.ExtensionContext): void => {
    const formatCommand = vscode.commands.registerCommand('ybwork-shaderlab.format', () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            vscode.window.showErrorMessage('没有活动的编辑器，无法格式化文档！');
            return;
        }

        const document = editor.document;
        const supported = ['shaderlab', 'hlsl', 'cg'];
        if (!supported.includes(document.languageId)) {
            vscode.window.showErrorMessage(`当前文档语言为 ${document.languageId}，不是 shaderlab/hlsl，无法格式化！`);
            return;
        }

        vscode.commands.executeCommand('editor.action.formatDocument').then(() => {
            vscode.window.showInformationMessage('文档已格式化！');
        });
    });

    context.subscriptions.push(formatCommand);
};

/**
 * 注册手动激活命令
 */
const registerActivateCommand = (context: vscode.ExtensionContext): void => {
    const activateCommand = vscode.commands.registerCommand('ybwork-shaderlab.activate', () => {
        vscode.window.showInformationMessage('Beautify ShaderLab 已手动激活！');
    });
    context.subscriptions.push(activateCommand);
};

/**
 * 扩展激活：启动 ShaderLab 语言服务器
 */
const activate = (context: vscode.ExtensionContext) => {
    // 语言服务器入口
    const serverModule = context.asAbsolutePath(path.join('dist', 'server', 'server.js'));

    const serverOptions: ServerOptions = {
        run: { module: serverModule, transport: TransportKind.ipc },
        debug: {
            module: serverModule,
            transport: TransportKind.ipc,
            options: { execArgv: ['--nolazy', '--inspect=6010'] },
        },
    };

    const clientOptions: LanguageClientOptions = {
        // 由语言服务器统一处理 shaderlab 与 hlsl/cg
        documentSelector: [
            { scheme: 'file', language: 'shaderlab' },
            { scheme: 'file', language: 'hlsl' },
            { scheme: 'file', language: 'cg' },
        ],
        synchronize: {
            // shader 文件变化时刷新 include 索引（扩展名与 package.json 的语言注册保持一致）
            fileEvents: vscode.workspace.createFileSystemWatcher('**/*.{shader,cginc,hlsl,hlsli,compute,cg}'),
        },
    };

    client = new LanguageClient(
        'ybwork-shaderlab',
        'Beautify ShaderLab',
        serverOptions,
        clientOptions
    );
    client.start();

    registerActivateCommand(context);
    registerFormatCommand(context);

    console.log('Beautify ShaderLab 语言客户端已启动');
};

/**
 * 扩展停用
 */
const deactivate = async (): Promise<void> => {
    if (!client)
        return;
    await client.stop();
    client = undefined;
};

export {
    activate,
    deactivate,
};
