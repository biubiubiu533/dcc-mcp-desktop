import { describe, expect, it } from 'vitest';
import {
  classifyMermaidSource,
  extractMermaidBlocks,
  verifyRenderedMermaidBlock,
} from './mermaidVerification';

const VALID_FLOWCHART = `flowchart TD
  A[Start] --> B{Theme}
  B -->|Dark| C[Apply dark]
  B -->|Light| D[Apply light]`;

describe('mermaidVerification', () => {
  it('classifies valid flowcharts, unsupported types, and parse failures', () => {
    expect(classifyMermaidSource(VALID_FLOWCHART)).toEqual({
      supported: true,
      diagramType: 'flowchart',
      status: 'ok',
    });

    const seq = classifyMermaidSource('sequenceDiagram\n  Alice->>Bob: Hi');
    expect(seq.status).toBe('unsupported');
    expect(seq.diagramType).toBe('sequenceDiagram');

    expect(classifyMermaidSource('').status).toBe('parse_error');
    expect(classifyMermaidSource('not a diagram\nA --> B').status).toBe('parse_error');
    expect(classifyMermaidSource('flowchart TD\n  A -->').status).toBe('parse_error');
    expect(classifyMermaidSource('flowchart TD\n  subgraph G\n  A --> B').status).toBe('parse_error');
    expect(classifyMermaidSource('flowchart TD\n  A[Unclosed --> B').status).toBe('parse_error');
  });

  it('extracts fenced mermaid blocks from markdown', () => {
    const md = [
      '# Report',
      '```mermaid',
      VALID_FLOWCHART,
      '```',
      '```ts',
      'const x = 1;',
      '```',
    ].join('\n');
    const blocks = extractMermaidBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain('flowchart TD');
  });

  it.each(['dark', 'light'] as const)('verifies rendered SVG output in %s theme across chat and report surfaces', (theme) => {
    for (const surface of ['chat', 'report'] as const) {
      // Tab opened / container missing or empty must NOT count as rendered success.
      expect(verifyRenderedMermaidBlock(null, VALID_FLOWCHART, theme, surface).status).toBe('pending');
      expect(
        verifyRenderedMermaidBlock(
          { querySelector: () => null, textContent: 'Loading...' },
          VALID_FLOWCHART,
          theme,
          surface,
        ).status,
      ).toBe('pending');

      // Rendered SVG output counts as success.
      const rendered = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) => (selector === 'svg' ? { innerHTML: '<g></g>' } : null),
          textContent: '',
        },
        VALID_FLOWCHART,
        theme,
        surface,
      );
      expect(rendered).toMatchObject({
        status: 'rendered',
        diagramType: 'flowchart',
        theme,
        surface,
        hasSvg: true,
      });

      // Renderer syntax error marker overrides SVG presence.
      const failed = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) =>
            selector.includes('error') ? { textContent: 'Syntax error in text' } : { innerHTML: '<g></g>' },
          textContent: 'Syntax error in text',
        },
        VALID_FLOWCHART,
        theme,
        surface,
      );
      expect(failed.status).toBe('parse_error');
      expect(failed.hasSvg).toBe(false);

      // AgentDiagramBlock fallback mode counts as parse failure, never rendered.
      const fallback = verifyRenderedMermaidBlock(
        {
          querySelector: (selector) =>
            selector.includes('data-diagram-kind="fallback"') ? { innerHTML: '' } : null,
          textContent: '',
        },
        VALID_FLOWCHART,
        theme,
        surface,
      );
      expect(fallback.status).toBe('parse_error');
      expect(fallback.hasSvg).toBe(false);

      // Unsupported diagram type stays distinct from parse failure.
      const unsupported = verifyRenderedMermaidBlock(
        { querySelector: () => ({ innerHTML: '<g></g>' }), textContent: '' },
        'pie\n  "Dark" : 60\n  "Light" : 40',
        theme,
        surface,
      );
      expect(unsupported.status).toBe('unsupported');
      expect(unsupported.diagramType).toBe('pie');
    }
  });
});
