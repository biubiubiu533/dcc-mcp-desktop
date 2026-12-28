/**
 * Deterministic verification helpers for Mermaid blocks rendered in chat and the
 * report pane. Distinguishes rendered output, unsupported diagram types, and
 * parse failures so opening a tab alone never counts as rendering success.
 */

import { parseMermaidDiagram } from '@auroraview/agent-ui/diagrams';

export type MermaidRenderStatus = 'pending' | 'rendered' | 'unsupported' | 'parse_error';

export type MermaidSurface = 'chat' | 'report';

export interface MermaidClassification {
  supported: boolean;
  diagramType: string | null;
  status: 'ok' | 'unsupported' | 'parse_error';
  message?: string;
}

export interface MermaidVerificationResult {
  status: MermaidRenderStatus;
  diagramType: string | null;
  theme: 'dark' | 'light';
  surface: MermaidSurface;
  hasSvg: boolean;
  message?: string;
}

const FLOWCHART_HEADER_RE = /^(?:flowchart|graph)(?:\s+(TD|TB|BT|RL|LR))?\s*;?\s*$/i;
const KNOWN_NON_FLOWCHART_RE =
  /^(sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|mindmap|timeline|zenuml|sankey-beta|xychart-beta|block-beta|packet-beta|kanban|architecture-beta)\b/i;

function stripInitDirectives(source: string): string {
  let result = '';
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf('%%{', cursor);
    if (start === -1) {
      result += source.slice(cursor);
      break;
    }
    const end = source.indexOf('}%%', start + 3);
    if (end === -1) {
      // Unfinished directive opener: preserve remainder without rescanning suffixes.
      result += source.slice(cursor);
      break;
    }
    result += source.slice(cursor, start);
    cursor = end + 3;
  }
  return result;
}

function stripDirectivesAndComments(source: string): string[] {
  const withoutInit = stripInitDirectives(source);
  return withoutInit
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('%%'));
}

function hasBalancedDelimiters(body: string): boolean {
  const stack: string[] = [];
  let inDoubleQuote = false;
  let escaped = false;
  const pairs: Record<string, string> = { ']': '[', '}': '{', ')': '(' };

  for (const ch of body) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (inDoubleQuote) continue;
    if (ch === '[' || ch === '{' || ch === '(') {
      stack.push(ch);
    } else if (ch === ']' || ch === '}' || ch === ')') {
      if (stack.pop() !== pairs[ch]) return false;
    }
  }
  return !inDoubleQuote && stack.length === 0;
}

export function classifyMermaidSource(source: string): MermaidClassification {
  const lines = stripDirectivesAndComments(source);
  if (lines.length === 0) {
    return {
      supported: false,
      diagramType: null,
      status: 'parse_error',
      message: 'Empty Mermaid diagram source.',
    };
  }

  const header = lines[0];
  const nonFlowMatch = KNOWN_NON_FLOWCHART_RE.exec(header);
  if (nonFlowMatch?.[1].toLowerCase() === 'sequencediagram') {
    const parsed = parseMermaidDiagram(source);
    return {
      supported: true, diagramType: 'sequenceDiagram',
      status: parsed?.kind === 'sequence' ? 'ok' : 'parse_error',
    };
  }
  if (nonFlowMatch) {
    return {
      supported: false,
      diagramType: nonFlowMatch[1],
      status: 'unsupported',
      message: `Unsupported Mermaid diagram type: ${nonFlowMatch[1]}.`,
    };
  }

  if (!FLOWCHART_HEADER_RE.test(header)) {
    return {
      supported: false,
      diagramType: null,
      status: 'parse_error',
      message: `Invalid Mermaid header: "${header}".`,
    };
  }

  const bodyLines = lines.slice(1);
  if (bodyLines.length === 0) {
    return {
      supported: true,
      diagramType: 'flowchart',
      status: 'parse_error',
      message: 'Flowchart contains no nodes or edges.',
    };
  }

  let subgraphDepth = 0;
  for (const line of bodyLines) {
    if (/^subgraph\b/i.test(line)) {
      subgraphDepth += 1;
      continue;
    }
    if (/^end\s*;?\s*$/i.test(line)) {
      subgraphDepth -= 1;
      if (subgraphDepth < 0) {
        return {
          supported: true,
          diagramType: 'flowchart',
          status: 'parse_error',
          message: 'Unexpected "end" without a matching "subgraph".',
        };
      }
      continue;
    }
    if (/(?:-->|---|-\.->|==>)\s*$/.test(line)) {
      return {
        supported: true,
        diagramType: 'flowchart',
        status: 'parse_error',
        message: `Dangling edge in line: "${line}".`,
      };
    }
  }

  if (subgraphDepth !== 0) {
    return {
      supported: true,
      diagramType: 'flowchart',
      status: 'parse_error',
      message: 'Unclosed "subgraph" block in flowchart.',
    };
  }

  if (!hasBalancedDelimiters(bodyLines.join('\n'))) {
    return {
      supported: true,
      diagramType: 'flowchart',
      status: 'parse_error',
      message: 'Unbalanced brackets or quotes in flowchart.',
    };
  }

  return {
    supported: true,
    diagramType: 'flowchart',
    status: 'ok',
  };
}

export function extractMermaidBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const re = /```mermaid[^\n]*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    blocks.push(match[1] ?? '');
  }
  return blocks;
}

export interface MermaidContainerLike {
  querySelector(selector: string): { textContent?: string | null; innerHTML?: string } | null;
  textContent?: string | null;
}

export function verifyRenderedMermaidBlock(
  container: MermaidContainerLike | null | undefined,
  source: string,
  theme: 'dark' | 'light',
  surface: MermaidSurface = 'chat',
): MermaidVerificationResult {
  const classification = classifyMermaidSource(source);
  if (classification.status === 'unsupported') {
    return {
      status: 'unsupported',
      diagramType: classification.diagramType,
      theme,
      surface,
      hasSvg: false,
      message: classification.message,
    };
  }
  if (classification.status === 'parse_error') {
    return {
      status: 'parse_error',
      diagramType: classification.diagramType,
      theme,
      surface,
      hasSvg: false,
      message: classification.message,
    };
  }

  if (!container) {
    return {
      status: 'pending',
      diagramType: classification.diagramType,
      theme,
      surface,
      hasSvg: false,
      message: 'Diagram container has not mounted yet.',
    };
  }

  const fallbackNode = container.querySelector('[data-diagram-kind="fallback"]');
  if (fallbackNode) {
    return {
      status: 'parse_error',
      diagramType: classification.diagramType,
      theme,
      surface,
      hasSvg: false,
      message: 'Diagram renderer fell back to raw source code.',
    };
  }

  const errorNode = container.querySelector('[data-diagram-error], .error-icon, .error-text');
  if (errorNode) {
    return {
      status: 'parse_error',
      diagramType: classification.diagramType,
      theme,
      surface,
      hasSvg: false,
      message: errorNode.textContent?.trim() || 'Mermaid renderer reported a syntax error.',
    };
  }

  const svg = container.querySelector('svg.av-diagram-svg');
  const svgContent = svg?.innerHTML ?? svg?.textContent ?? '';
  if (svg && svgContent.trim().length > 0) {
    return {
      status: 'rendered',
      diagramType: classification.diagramType,
      theme,
      surface,
      hasSvg: true,
    };
  }

  return {
    status: 'pending',
    diagramType: classification.diagramType,
    theme,
    surface,
    hasSvg: false,
    message: 'Mermaid SVG output has not been rendered yet.',
  };
}
