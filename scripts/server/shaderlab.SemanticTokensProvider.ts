import { DocumentSymbol, SemanticTokens, SemanticTokensBuilder, SemanticTokensLegend, SymbolKind } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
    HLSL_ALL_FUNCTIONS, HLSL_ALL_KEYWORDS, HLSL_ALL_SEMANTICS, HLSL_BUFFER_TYPES,
    HLSL_MATRIX_TYPES, HLSL_CONTROL_KEYWORDS, HLSL_MODIFIER_KEYWORDS, HLSL_RW_TEXTURE_TYPES, HLSL_SAMPLER_TYPES, HLSL_SCALAR_TYPES,
    HLSL_TEXTURE_TYPES, HLSL_VECTOR_TYPES,
} from '../hlsl.Builtins.js';
import { parseCodeBlocks } from './shared.CodeBlock.js';
import { buildBracketMap } from './shared.DocumentSymbolProvider.js';
import { isInstancingBufferBoundary } from './shared.ResourceTypes.js';
import { normalizedDocument } from './shared.TextUtils.js';
import { Token, tokenize } from './shared.Tokenizer.js';

const tokenTypes = [
    'type', 'struct', 'variable', 'property', 'method', 'macro', 'keyword',
    'comment', 'string', 'number', 'operator', 'parameter', 'decorator', 'enumMember', 'function',
    'shaderPragma', 'shaderPragmaStage', 'shaderPragmaEntryPoint', 'shaderSemantic',
] as const;
const tokenModifiers = ['declaration', 'defaultLibrary', 'controlFlow', 'storage', 'literal', 'directive'] as const;
const legend: SemanticTokensLegend = { tokenTypes: [...tokenTypes], tokenModifiers: [...tokenModifiers] };

type TokenType = typeof tokenTypes[number];
type Modifier = typeof tokenModifiers[number];
type Style = { type: TokenType; modifier?: Modifier };
type Highlight = Style & { start: number; end: number };

const hlslTypes = new Set([
    ...HLSL_SCALAR_TYPES, ...HLSL_VECTOR_TYPES, ...HLSL_MATRIX_TYPES, ...HLSL_SAMPLER_TYPES,
    ...HLSL_TEXTURE_TYPES, ...HLSL_RW_TEXTURE_TYPES, ...HLSL_BUFFER_TYPES, 'void', 'vector', 'matrix',
]);
const isHlslType = (name: string): boolean =>
    hlslTypes.has(name) || /^(?:fixed|float|half|int|uint|bool|double)[1-4]?(?:x[1-4])?$/.test(name);
const hlslKeywordModifiers = new Map<string, Modifier>([
    ...HLSL_CONTROL_KEYWORDS.filter(name => name !== 'clip').map(name => [name, 'controlFlow'] as const),
    ...HLSL_MODIFIER_KEYWORDS.map(name => [name, 'storage'] as const),
    ...['true', 'false', 'NULL'].map(name => [name, 'literal'] as const),
]);
const hlslKeywords = new Set([...HLSL_ALL_KEYWORDS, 'cbuffer', 'tbuffer', 'packoffset', 'register', 'typedef']);
const hlslFunctions = new Set(HLSL_ALL_FUNCTIONS.map(func => func.name));
const hlslSemantics = new Set(HLSL_ALL_SEMANTICS.map(semantic => semantic.name.toLowerCase().replace(/\d+$/, '')));
const shaderKeywords = new Set((
    'Shader SubShader Pass Category Properties Name Tags Fallback CustomEditor CustomEditorForRenderPipeline '
    + 'Cull ZWrite ZTest Offset Blend BlendOp ColorMask AlphaToMask AlphaToCoverage LOD Lighting Stencil Ref '
    + 'ReadMask WriteMask Comp CompBack CompFront Fail FailBack FailFront ZFail ZFailBack ZFailFront '
    + 'PassBack PassFront UsePass GrabPass Dependency Material Diffuse Ambient Shininess Specular Emission '
    + 'Fog Mode Density SeparateSpecular SetTexture Combine ConstantColor Matrix AlphaTest ColorMaterial BindChannels Bind'
).toLowerCase().split(' '));
const shaderValues = new Set((
    'Back Front On Off AmbientAndDiffuse Emission Less Greater LEqual GEqual Equal NotEqual Always Never '
    + 'Keep Zero Replace IncrSat DecrSat Invert IncrWrap DecrWrap One SrcColor SrcAlpha DstColor DstAlpha '
    + 'OneMinusSrcColor OneMinusSrcAlpha OneMinusDstColor OneMinusDstAlpha SrcAlphaSaturate Add Sub RevSub Min Max'
).toLowerCase().split(' '));
const propertyTypes = new Set('range float int integer color vector 1d 2d 2darray 3d 3darray cube cubearray any'.split(' '));
const operators = new Set('= + - * / % ! ~ & | ^ ? < > ++ -- += -= *= /= %= &= |= ^= == != <= >= && || << >> <<= >>= ->'.split(' '));
const declarationTypes = new Map<SymbolKind, TokenType>([
    [SymbolKind.Struct, 'struct'], [SymbolKind.Field, 'property'], [SymbolKind.Variable, 'variable'],
    [SymbolKind.Property, 'property'], [SymbolKind.Method, 'function'], [SymbolKind.Function, 'function'],
]);

const propertyTypeToken = (tokens: readonly Token[], nameIndex: number): Token | undefined => {
    const open = tokens[nameIndex + 1];
    const displayName = tokens[nameIndex + 2];
    const comma = tokens[nameIndex + 3];
    const type = tokens[nameIndex + 4];
    if (open?.text === '(' && displayName?.kind === 'string' && comma?.text === ','
        && type && propertyTypes.has(type.text.toLowerCase()))
        return type;
    return undefined;
};

const collectPropertyAttributes = (
    tokens: readonly Token[], index: number, end: number, styles: Map<number, Style>,
): void => {
    let depth = 0;
    for (; index < tokens.length && tokens[index].start < end; index++) {
        const token = tokens[index];
        if (token.text === '{')
            depth++;
        else if (token.text === '}')
            depth--;
        if (depth === 1 && token.text === '[' && tokens[index + 1]?.kind === 'identifier')
            styles.set(tokens[index + 1].start, { type: 'decorator' });
    }
};

const findFunctionBodyStart = (tokens: readonly Token[], index: number, end: number): number => {
    for (; index < tokens.length && tokens[index].start < end; index++) {
        if (tokens[index].text === '{')
            return tokens[index].start;
    }
    return -1;
};

type VariableBinding = { start: number; end: number; type: 'variable' | 'parameter' };

const enclosingBraceEnds = (tokens: readonly Token[]): number[] => {
    const pairs = buildBracketMap(tokens);
    const stack: number[] = [];
    return tokens.map(token => {
        while (stack.length && stack[stack.length - 1] <= token.start)
            stack.pop();
        const end = token.text === '{' ? pairs.get(token.start) : undefined;
        if (end !== undefined)
            stack.push(end);
        return stack[stack.length - 1] ?? Infinity;
    });
};

const collectDeclarationType = (
    tokens: readonly Token[], index: number, detail: string | undefined, styles: Map<number, Style>,
): void => {
    const token = tokens[index];
    const name = detail?.match(/^\w+/)?.[0];
    if (!token || token.kind !== 'identifier' || token.text !== name || hlslKeywords.has(name))
        return;
    if (!isHlslType(name))
        styles.set(token.start, { type: 'struct' });
};

const collectDeclarations = (
    source: TextDocument, tokens: readonly Token[], indexes: ReadonlyMap<number, number>, symbols: readonly DocumentSymbol[],
) => {
    const styles = new Map<number, Style>();
    const bindings = new Map<string, VariableBinding[]>();
    const braceEnds = enclosingBraceEnds(tokens);
    const recordBinding = (name: string, binding: VariableBinding): void => {
        const existing = bindings.get(name);
        if (existing)
            existing.push(binding);
        else
            bindings.set(name, [binding]);
    };
    const markDeclaredType = (node: DocumentSymbol, index: number): void => {
        if (node.kind === SymbolKind.Property) {
            const propertyType = propertyTypeToken(tokens, index);
            if (propertyType)
                styles.set(propertyType.start, { type: 'type' });
            return;
        }
        const typeIndex = indexes.get(source.offsetAt(node.range.start));
        if (typeIndex !== undefined && typeIndex < index)
            collectDeclarationType(tokens, typeIndex, node.detail, styles);
    };
    const markDeclaration = (
        node: DocumentSymbol, index: number, type: TokenType, scopeEnd: number, bodyStart: number, fields: boolean,
    ): void => {
        const start = tokens[index].start;
        const parameter = bodyStart >= 0 && start < bodyStart && type === 'variable';
        styles.set(start, { type: parameter ? 'parameter' : type, modifier: 'declaration' });
        if (type !== 'struct')
            markDeclaredType(node, index);
        const variable = node.kind === SymbolKind.Variable || node.kind === SymbolKind.Field;
        if (variable && !fields) {
            const end = bodyStart >= 0 && !parameter ? Math.min(scopeEnd, braceEnds[index]) : scopeEnd;
            recordBinding(node.name, { start, end, type: parameter ? 'parameter' : 'variable' });
        }
    };
    const visit = (nodes: readonly DocumentSymbol[], scopeEnd = Infinity, bodyStart = -1, fields = false): void => {
        for (const node of nodes) {
            const index = indexes.get(source.offsetAt(node.selectionRange.start));
            const type = declarationTypes.get(node.kind);
            const end = source.offsetAt(node.range.end);
            let childBodyStart = -1;
            if (index !== undefined && node.kind === SymbolKind.Package && node.name === 'Properties')
                collectPropertyAttributes(tokens, index, end, styles);
            if (index !== undefined && type && tokens[index].text === node.name) {
                markDeclaration(node, index, type, scopeEnd, bodyStart, fields);
                if (type === 'function')
                    childBodyStart = findFunctionBodyStart(tokens, index + 1, end);
            }
            const bounded = childBodyStart >= 0 || node.kind === SymbolKind.Module || node.kind === SymbolKind.Namespace;
            visit(node.children ?? [], bounded ? end : scopeEnd, childBodyStart, type === 'struct' && node.detail === node.name);
        }
    };
    visit(symbols);
    return { styles, bindings };
};
const lexicalStyles = new Map<string, TokenType>([
    ['comment', 'comment'], ['number', 'number'], ['string', 'string'],
]);

const classifyHlsl = (token: Token, previous?: Token, next?: Token): Style | undefined => {
    const name = token.text;
    if (previous?.text === '.')
        return { type: next?.text === '(' ? 'method' : 'property' };
    const keywordModifier = hlslKeywordModifiers.get(name);
    if (keywordModifier)
        return { type: 'keyword', modifier: keywordModifier };
    if (isHlslType(name))
        return { type: 'type', modifier: 'defaultLibrary' };
    if (next?.text === '(' && hlslFunctions.has(name))
        return { type: 'function', modifier: 'defaultLibrary' };
    if (hlslKeywords.has(name))
        return { type: 'keyword' };
    if (previous?.text === ':' && (/^sv_/i.test(name) || hlslSemantics.has(name.toLowerCase().replace(/\d+$/, ''))))
        return { type: 'shaderSemantic', modifier: 'defaultLibrary' };
    if (next?.text === '(')
        return { type: 'function' };
    return undefined;
};

const classifyShader = (token: Token): Style | undefined => {
    const name = token.text.toLowerCase();
    if (shaderKeywords.has(name))
        return { type: 'keyword' };
    if (shaderValues.has(name) || /^[rgba]{1,4}$/.test(name))
        return { type: 'enumMember' };
    return undefined;
};

const classifyToken = (token: Token, shader: boolean, previous?: Token, next?: Token): Style | undefined => {
    const type = lexicalStyles.get(token.kind);
    if (type)
        return { type };
    if (token.kind === 'punct' && operators.has(token.text))
        return { type: 'operator' };
    if (token.kind === 'identifier')
        return shader ? classifyShader(token) : classifyHlsl(token, previous, next);
    return undefined;
};

const pragmaStages = new Set(['vertex', 'fragment', 'geometry']);

// Unity 的 pragma 参数位置决定着色，避免把阶段和入口名当成普通 HLSL 标识符。
const highlightPragma = (operand: string, offset: number, highlights: Highlight[]): void => {
    const parts = tokenize(operand, false);
    const option = parts[0];
    const stage = pragmaStages.has(option.text);
    for (const [index, part] of parts.entries()) {
        let type = lexicalStyles.get(part.kind);
        if (index === 0 && part.kind === 'identifier')
            type = stage ? 'shaderPragmaStage' : 'shaderPragma';
        if (index === 1 && stage && part.kind === 'identifier')
            type = 'shaderPragmaEntryPoint';
        if (index > 0 && option.text === 'shader_feature_local' && part.kind === 'identifier')
            type = 'keyword';
        if (type)
            highlights.push({ start: offset + part.start, end: offset + part.end, type });
    }
};

const conditionalDirectives = new Set(['if', 'ifdef', 'ifndef', 'elif', 'elifdef', 'elifndef', 'else', 'endif']);
const highlightDirective = (token: Token, highlights: Highlight[], macroNames: Set<string>): void => {
    const head = /^#[\t ]*([a-zA-Z_]\w*)/.exec(token.text);
    if (!head)
        return;
    const end = token.start + head[0].length;
    const directive = head[1];
    if (conditionalDirectives.has(directive))
        return;
    const operand = token.text.slice(head[0].length);
    if (directive === 'pragma') {
        highlights.push({ start: token.start, end, type: 'shaderPragma' });
        highlightPragma(operand, end, highlights);
        return;
    }
    highlights.push({ start: token.start, end, type: 'keyword', modifier: 'directive' });
    const path = directive === 'include' || directive === 'include_with_pragmas' ? /^[\t ]*(<[^>\n]*>)/.exec(operand) : null;
    const consumed = path?.[0].length ?? 0;
    if (path)
        highlights.push({ start: end + consumed - path[1].length, end: end + consumed, type: 'string' });
    // A second '#' in the operand is a macro operator. Keep offsets while exposing the rest of the line to the lexer.
    const parts = tokenize(operand.slice(consumed), false);
    const nameIndex = parts.findIndex(part => part.kind !== 'comment');
    for (const [index, part] of parts.entries()) {
        const start = end + consumed + part.start;
        const partEnd = end + consumed + part.end;
        if (index === nameIndex && part.kind === 'identifier' && directive === 'define') {
            macroNames.add(part.text);
            highlights.push({ start, end: partEnd, type: 'macro', modifier: 'declaration' });
            continue;
        }
        const style = part.kind === 'identifier' && macroNames.has(part.text) ? { type: 'macro' as const }
            : classifyToken(part, false, parts[index - 1], parts[index + 1]);
        if (style)
            highlights.push({ start, end: partEnd, ...style });
    }
};

const encodeHighlights = (source: TextDocument, highlights: readonly Highlight[]): SemanticTokens => {
    const text = source.getText();
    const builder = new SemanticTokensBuilder();
    for (const { start, end, type, modifier } of highlights) {
        const typeIndex = tokenTypes.indexOf(type);
        const modifiers = modifier ? 1 << tokenModifiers.indexOf(modifier) : 0;
        for (let offset = start; offset < end;) {
            const newline = text.indexOf('\n', offset);
            const lineEnd = newline === -1 ? end : Math.min(newline, end);
            const position = source.positionAt(offset);
            if (lineEnd > offset)
                builder.push(position.line, position.character, lineEnd - offset, typeIndex, modifiers);
            offset = lineEnd + 1;
        }
    }
    return builder.build();
};

const findVisibleBinding = (bindings: readonly VariableBinding[] | undefined, offset: number): VariableBinding | undefined => {
    let nearest: VariableBinding | undefined;
    for (const binding of bindings ?? []) {
        if (binding.start < offset && offset < binding.end && (!nearest || nearest.start < binding.start))
            nearest = binding;
    }
    return nearest;
};
const getTokenStyle = (
    token: Token, code: readonly Token[], index: number, shader: boolean,
    structs: ReadonlySet<string>, macros: ReadonlySet<string>, bindings: ReadonlyMap<string, readonly VariableBinding[]>,
): Style | undefined => {
    const previous = code[index - 1];
    const next = code[index + 1];
    if (!shader && token.kind === 'identifier' && previous?.text !== '.') {
        if (index >= 2 && isInstancingBufferBoundary(code, index - 2))
            return { type: 'property' };
        if (code[index - 2]?.text === 'UNITY_ACCESS_INSTANCED_PROP' && previous?.text === '(' && next?.text === ',')
            return { type: 'property' };
        if (token.text === 'UNITY_VERTEX_INPUT_INSTANCE_ID' || token.text === 'UNITY_VERTEX_OUTPUT_STEREO')
            return { type: 'property' };
        if (macros.has(token.text))
            return { type: 'macro' };
        const binding = findVisibleBinding(bindings.get(token.text), token.start);
        if (binding)
            return { type: binding.type };
        if (structs.has(token.text))
            return { type: 'struct' };
    }
    return classifyToken(token, shader, previous, next);
};

const buildSemanticTokens = (
    document: TextDocument,
    getSymbols: (document: TextDocument) => readonly DocumentSymbol[],
): SemanticTokens => {
    const source = normalizedDocument(document);
    const tokens = tokenize(source.getText());
    const code = tokens.filter(token => token.kind !== 'comment' && token.kind !== 'preprocessor');
    const indexes = new Map(code.map((token, index) => [token.start, index]));
    const { styles: declarations, bindings } = collectDeclarations(source, code, indexes, getSymbols(document));
    const blocks = parseCodeBlocks(source, document.languageId, true);
    const markers = new Set(blocks.flatMap(block => [
        block.startKeywordOffset,
        ...(block.endKeywordRange.start.character < block.endKeywordRange.end.character ? [block.endKeywordOffset] : []),
    ]));
    const highlights: Highlight[] = [];
    const macroNames = new Set<string>();
    const structs = new Set(code.filter((token, index) => declarations.get(token.start)?.type === 'struct'
        && code[index - 1]?.text === 'struct').map(token => token.text));
    let blockIndex = 0;
    for (const token of tokens) {
        while (blockIndex < blocks.length && token.start >= blocks[blockIndex].bodyEndOffset)
            blockIndex++;
        const block = blocks[blockIndex];
        const shader = document.languageId === 'shaderlab' && (!block || token.start < block.bodyStartOffset);
        if (token.kind === 'preprocessor') {
            highlightDirective(token, highlights, macroNames);
            continue;
        }
        const index = indexes.get(token.start) ?? -1;
        const style = markers.has(token.start) ? { type: 'keyword' as const }
            : declarations.get(token.start) ?? getTokenStyle(token, code, index, shader, structs, macroNames, bindings);
        if (style)
            highlights.push({ start: token.start, end: token.end, ...style });
    }
    return encodeHighlights(source, highlights);
};

export { legend, tokenTypes, tokenModifiers, buildSemanticTokens };
