import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileAttachment, ImageAttachment, ImageDownload } from './ChatAttachments';
import { readReference } from '../../windows/main/cuemesh/ReferenceImage';
import { SessionImageGallery } from '../SessionImageGallery';
import { cuemeshClient } from '../../api/cuemeshClient';
import {
  attachmentCaption, attachmentCategory, attachmentName, canOpenWorkspaceFile, canPreviewChatFileRef,
  canPreviewChatHref, canPreviewChatPath, fileCard, fileMetadata,
  imageCard, isPreviewText, localPlayer, publicFileLabel, localSelection, readSelection, restoredFiles,
} from '../../lib/chatAttachments';
import type { AttachedFileRef, AttachedImageRef } from '../../types/workbench';

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, data?: { name: string }) => data?.name ? key + ':' + data.name : key,
  }),
}));

function selected(type: string, name: string, value = 'clip'): AttachedFileRef {
  return { ...localSelection(new File([value], name, { type }), 'local'), readState: undefined };
}
let view: ReturnType<typeof create>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => {
  if (view) act(() => view.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DCC Buddy attachment projection', () => {
  it.each([
    ['audio/wav', 'wrong.jpg', 'audio'], ['video/webm', 'wrong.txt', 'video'],
    ['application/pdf', 'wrong.mp4', 'document'], ['text/plain', 'note.txt', 'text'],
    ['text/x-diff', 'change.diff', 'code'], ['application/json', 'data', 'code'],
    ['model/gltf-binary', 'demo.glb', 'model3d'], ['application/zip', 'archive.zip', 'archive'],
    ['application/unknown', 'fake.png', 'file'], ['image/svg+xml', 'unsafe.svg', 'image'],
    ['application/octet-stream', 'test.fbx', 'model3d'], ['', 'notes.md', 'text'],
    ['', 'sound.mp3', 'audio'], ['', 'a.patch', 'code'], ['text/csv', 'data.csv', 'spreadsheet'],
    ['', 'demo', 'file'],
  ])('uses MIME first for %s %s with explicit fallback %s', async (mime, name, category) => {
    const selection = selected(mime, name);
    expect(attachmentCategory(name, mime)).toBe(category);
    const file = await readSelection(selection) as AttachedFileRef;
    expect(fileCard(file)).toMatchObject({ id: 'local', name, sizeBytes: 4 });
    const text = ['text', 'code', 'spreadsheet'].includes(category);
    expect(isPreviewText(file)).toBe(text);
    expect(file.previewContent).toBe(text ? 'clip' : undefined);
    expect(canOpenWorkspaceFile(file)).toBe(false);
    const html = renderToStaticMarkup(h(FileAttachment, { file }));
    expect(html).toContain('av-agent-attachment');
    expect(html).toContain(text ? 'chat.attachments.excerpt' : 'chat.attachments.metadata');
    expect(html).not.toMatch(/<(?:iframe|script|object|embed|audio|video)\b/);
  });

  it.each(['run.exe', 'task.cmd', 'script.bat', 'tool.ps1', 'link.url', 'page.html', 'page.svg', 'unknown.xyz',
    '../other/notes.txt', '//share/team/notes.txt', 'https://host/file.txt', 'folder%2frun.cmd'])(
    'never lets display metadata authorize opening %s', path => {
      const file = { ...selected('text/plain', 'notes.txt'), localFile: undefined, path };
      expect(canOpenWorkspaceFile(file)).toBe(false);
      expect(renderToStaticMarkup(h(FileAttachment, { file, onOpenFile: vi.fn() }))).not.toContain('<button');
    },
  );

  it('uses the same byte checks for the CueMesh picker before uploading', async () => {
    const template = new File(['<html>'], 'fake.png', { type: 'image/png' });
    await expect(readReference(template)).rejects.toThrow();
    const bytes = Uint8Array.from(atob('iVBORw0KGgo='), value => value.charCodeAt(0));
    await expect(readReference(new File([bytes], 'ok.png', { type: 'image/png' }))).resolves.toBe('iVBORw0KGgo=');
    await expect(readReference(new File([bytes], 'mismatch.jpg', { type: 'image/jpeg' }))).rejects.toThrow();
  });

  it('requires validated raster bytes and a matching safe extension for an image download', () => {
    const render = (src: string, name: string) => renderToStaticMarkup(h(ImageDownload, { src, name }));
    expect(render('data:image/png;base64,PGh0bWw+', 'fake.png')).toBe('');
    expect(render('data:image/png;base64,iVBORw0KGgo=', 'private/fake.cmd')).toContain('download="fake.cmd.png"');
  });

  it('preserves literal hashes in filenames and local paths while keeping URI checks strict', () => {
    expect(attachmentName('hero#2.png')).toBe('hero#2.png');
    expect(attachmentName('renders/hero#2.png')).toBe('hero#2.png');
    expect(attachmentName('file:///C:/renders/hero.png#L10')).toBe('hero.png');
    expect(canPreviewChatPath('renders/hero#2.png')).toBe(true);
    expect(canPreviewChatPath('C:/renders/hero#2.png')).toBe(true);
    expect(canPreviewChatHref('renders/hero#2.png')).toBe(false);
    expect(canPreviewChatHref('renders/video.mp4#t=10,20')).toBe(true);
    expect(canPreviewChatFileRef('file:///C:/project/report.pdf', 'C:/project/report.pdf')).toBe(true);
    expect(canPreviewChatFileRef('file://server/share/x.pdf', 'share/x.pdf')).toBe(false);
    expect(canPreviewChatFileRef('file:///C:/renders/hero%232.png', 'C:/renders/hero#2.png')).toBe(true);
    expect(canPreviewChatFileRef('file:///C:/project/report.pdf#L1', 'C:/project/report.pdf')).toBe(false);
    expect(isPreviewText({ name: 'module.mjs', mimeType: '' })).toBe(true);
    expect(isPreviewText({ name: 'scene.xml', mimeType: '' })).toBe(true);
    expect(canOpenWorkspaceFile({
      ...selected('', 'module.mjs'), localFile: undefined, path: 'src/module.mjs',
    })).toBe(true);
  });

  it('never copies machine paths from an encoded label or a rejected clipboard entry', () => {
    expect(attachmentName('C%3A%5Cprivate%5Cnotes.txt')).toBe('notes.txt');
    expect(attachmentCaption('Caption\nC:/private/refused.exe', [{ name: 'notes.txt' }])).toBe('Caption');
  });

  it('retains successful thumbnails when only one authorized request needs retry', async () => {
    const ids = ['a'.repeat(32), 'b'.repeat(32)];
    const data = (id: string) => ({ id, name: 'C:/private/' + id[0] + '.png', mime_type: 'image/png' as const, data: 'iVBORw0KGgo=' });
    const read = vi.spyOn(cuemeshClient, 'getSessionImage')
      .mockResolvedValueOnce(data(ids[0])).mockRejectedValueOnce(new Error('Denied'))
      .mockResolvedValueOnce(data(ids[1]));
    await act(async () => {
      view = create(h(SessionImageGallery, { ids, sessionId: 's', compare: vi.fn() }));
    });
    expect(view.root.findAllByType('img')).toHaveLength(1);
    expect(JSON.stringify(view.toJSON())).not.toContain('private/');
    const retry = view.root.findAllByType('button').find(button => button.children.includes('chat.retryImages'));
    await act(async () => retry.props.onClick());
    expect(read.mock.calls.map(([owner, id]) => [owner, id])).toEqual([['s', ids[0]], ['s', ids[1]], ['s', ids[1]]]);
    expect(view.root.findAllByType('img')).toHaveLength(2);
  });

  it('uses bounded snippets and rejects binary, oversized or mislabeled image bytes', async () => {
    const text = selected('text/plain', 'large.txt', 'x'.repeat(50000));
    const read = vi.spyOn(text.localFile, 'text');
    expect((await readSelection(text) as AttachedFileRef).previewContent).toHaveLength(3000);
    expect(read).not.toHaveBeenCalled();
    expect((await readSelection(selected('text/plain', 'b', 'x\0binary')) as AttachedFileRef).previewContent).toBeUndefined();
    await expect(readSelection(selected('image/png', 'x.png', '<html>'))).rejects.toThrow('image-type');
    await expect(readSelection(selected('image/png', 'x.png', 'x'.repeat(1024 * 1024 + 1)))).rejects.toThrow('image-size');
    const jpeg = new File([new Uint8Array([255, 216, 255, 217])], 'screen.jpg');
    const image = await readSelection(localSelection(jpeg, 'id')) as AttachedImageRef;
    expect(imageCard(image)).toEqual({ id: 'id', kind: 'image', name: 'screen.jpg', typeLabel: 'image/jpeg', sizeBytes: 4 });
    const webp = await readSelection(selected('image/webp', 'x.webp', 'RIFF1234WEBP')) as AttachedImageRef;
    expect(webp.dataUrl).toMatch(/^data:image\/webp;base64,/);
  });

  it('keeps only display attributes and refuses to restore path or blob capabilities', () => {
    const local = selected('application/pdf', 'C:\\private\\brief.pdf');
    const dangerous = { ...local, path: 'file:///etc/passwd', previewContent: '<script>private</script>' };
    const meta = fileMetadata([dangerous]);
    expect(meta).toEqual([{ id: 'local', name: 'brief.pdf', size: 4, mime: 'application/pdf' }]);
    expect(attachmentName('')).toBe('file');
    expect(attachmentCaption('Caption\n"C:/private/brief.pdf"\nfile:///local/brief.pdf', [local])).toBe('Caption');
    expect(attachmentCaption('/other/reference', [local])).toBe('/other/reference');
    expect(attachmentCaption('C:/private/100%.png', [{ name: '100%.png' }])).toBe('');
    expect(publicFileLabel('src/scene.py')).toBe('src/scene.py');
    expect(publicFileLabel('C:/private/scene.py')).toBe('scene.py');
    expect(publicFileLabel('../../private/scene.py')).toBe('scene.py');
    const [file] = restoredFiles({ desktop_file_refs: [
      null, { ...meta[0], id: '../invalid' }, { ...meta[0], size: -1 }, { ...meta[0], path: 'C:/private', localFile: local.localFile },
    ] });
    expect(file).toMatchObject({ name: 'brief.pdf', path: '', metadataOnly: true });
    expect(localPlayer(file)).toBeUndefined();
    expect(canOpenWorkspaceFile(file)).toBe(false);
    const html = renderToStaticMarkup(h(FileAttachment, { file, onOpenFile: vi.fn() }));
    expect(html).toContain('chat.attachments.restored');
    expect(html).not.toMatch(/private|script|<button|href=/);
    expect(restoredFiles()).toEqual([]);
    expect(canOpenWorkspaceFile({ ...file, metadataOnly: false, path: 'https://wrong' })).toBe(false);
    expect(localPlayer(selected('application/octet-stream', 'fake.mp4'))).toBeUndefined();
  });

  it.each([['video/mp4', 'video'], ['audio/mpeg', 'audio']])('opens %s from a local object URL only after a click', (mime, tag) => {
    const grant = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const file = selected(mime, 'test');
    const remove = vi.fn();
    act(() => { view = create(h(FileAttachment, { file, onRemove: remove })); });
    expect(grant).toHaveBeenCalledWith(file.localFile);
    expect(view.root.findAllByType(tag)).toHaveLength(0);
    expect(view.root.findByType('a').props).toMatchObject({ download: file.name, href: 'blob:fixture' });
    act(() => view.root.findByProps({ 'aria-label': 'chat.attachments.open: test' }).props.onClick());
    expect(view.root.findByType(tag).props).toMatchObject({ controls: true, src: 'blob:fixture' });
    act(() => view.root.findByType(tag).props.onError());
    expect(view.root.findAllByType(tag)).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('chat.attachments.unavailable');
    act(() => view.root.findByProps({ 'aria-label': 'chat.attachments.remove:test' }).props.onClick());
    expect(remove).toHaveBeenCalledWith('local');
    act(() => view.update(h(FileAttachment, { file: { ...file, localFile: undefined, metadataOnly: true } })));
    expect(revoke).toHaveBeenCalledWith('blob:fixture');
    expect(view.root.findAllByType('a')).toHaveLength(0);
  });

  it('retries one failed read and keeps local paths out of DOM and download labels', () => {
    const file = { ...selected('text/plain', 'scene.py'), localFile: undefined, path: 'C:/private/scene.py' };
    const retry = vi.fn(), open = vi.fn();
    act(() => { view = create(h(FileAttachment, { file: { ...file, readState: 'failed' }, onRetry: retry })); });
    act(() => view.root.findByType('button').props.onClick());
    expect(retry).toHaveBeenCalledWith(file.id);
    act(() => view.update(h(FileAttachment, { file, onOpenFile: open })));
    expect(JSON.stringify(view.toJSON())).not.toContain('C:/private');
    act(() => view.root.findByType('button').props.onClick());
    expect(open).toHaveBeenCalledWith(file.path, file.name);
    act(() => view.update(h(FileAttachment, { file: { ...file, previewContent: '<script>text</script>' } })));
    act(() => view.root.findByType('button').props.onClick());
    expect(view.root.findByType('pre').children).toEqual(['<script>text</script>']);
    expect(view.root.findAllByType('script')).toHaveLength(0);
  });

  it('uses the shared thumbnail preview and exposes explicitly scoped image actions', () => {
    const image = { id: 'i', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', base64Data: 'iVBORw0KGgo=',
      name: 'image.png', mimeType: 'image/png', kind: 'upload' as const, uploadState: 'failed' as const };
    const html = renderToStaticMarkup(h(ImageAttachment, { image, onRemove: vi.fn(), onRetry: vi.fn() }));
    expect(html).toContain('image.png');
    expect(html).toContain('chat.attachments.uploadFailed');
    expect(html).toContain('av-agent-attachment');
    expect(renderToStaticMarkup(h(ImageDownload, { src: image.dataUrl, name: image.name }))).toContain('download="image.png"');
    expect(renderToStaticMarkup(h(ImageDownload, { src: 'file:///x.png', name: image.name }))).toBe('');
  });
});
