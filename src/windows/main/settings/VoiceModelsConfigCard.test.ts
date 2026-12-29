import { describe, expect, it } from 'vitest';
import { DEFAULT_APPROVAL } from './VoiceModelsConfigCard';

describe('voice approval defaults', () => {
  it('allows spoken confirmation for read-level actions by default', () => {
    expect(DEFAULT_APPROVAL).toMatchObject({ mode: 'voice', voice_max_risk: 'read' });
    expect(DEFAULT_APPROVAL.always_ui).toContain('delete');
  });
});
