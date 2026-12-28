import { useTranslation } from 'react-i18next';

function resourceLabels(index: 0 | 1 | 2) {
  const pick = (zh: string, en: string, ja: string) => [zh, en, ja][index];
  return {
    title: pick('资料空间', 'Resource Space', '資料スペース'),
    library: pick('资料库', 'Library', 'ライブラリ'),
    files: pick('工作区文件', 'Workspace files', '作業ファイル'),
    agent: pick('Agent 档案', 'Agent profile', 'Agent 設定'),
    search: pick('搜索文件', 'Find a file', 'ファイルを検索'),
    importFile: pick('从本机打开', 'Open local files', 'ローカルファイルを開く'),
    back: pick('返回文件列表', 'Back to files', 'ファイル一覧へ戻る'),
    refresh: pick('刷新文件', 'Refresh files', 'ファイルを更新'),
    noFiles: pick('没有匹配的文件', 'No matching files', '一致するファイルがありません'),
    selectFile: pick('选择文件查看内容', 'Select a file to preview', 'ファイルを選ぶとプレビューが表示されます'),
    unavailable: pick('请连接到当前工作区后重试。', 'Reconnect to this workspace and try again.', 'このワークスペースに再接続してください。'),
    loading: pick('加载中…', 'Loading…', '読み込み中…'),
    retry: pick('重试', 'Retry', '再試行'),
    refreshAgent: pick('刷新 Agent 档案', 'Refresh Agent profile', 'Agent 設定を更新'),
    readFailed: pick('无法读取文件，请检查文件和访问权限。', 'Cannot read this file. Check its location and your access.', 'ファイルの場所とアクセス権を確認してください。'),
    unsupported: pick('此文件暂不支持预览。', 'Preview is unavailable for this file.', 'このファイルはプレビューできません。'),
    download: pick('下载原文件', 'Download original', '元ファイルをダウンロード'),
    openFile: pick('在文件查看器中打开', 'Open in file viewer', 'ファイルビューアーで開く'),
    slides: pick('幻灯片', 'Slides', 'スライド'),
    fit: pick('适合窗口', 'Fit slide', '全体を表示'),
    width: pick('适合宽度', 'Fit width', '幅に合わせる'),
    edit: pick('编辑', 'Edit', '編集'),
    done: pick('完成编辑', 'Done', '編集終了'),
    present: pick('演示', 'Present', '発表'),
    exit: pick('退出演示', 'Exit presentation', '発表を終了'),
    previous: pick('上一页', 'Previous slide', '前のスライド'),
    next: pick('下一页', 'Next slide', '次のスライド'),
    export: pick('导出 PPTX', 'Export PPTX', 'PPTX を書き出す'),
    exportFailed: pick('导出失败，已保留编辑内容。', 'Export failed. Your edits are still here.', '書き出しに失敗しました。編集内容は保持されています。'),
    draft: pick('未保存', 'Unsaved', '未保存'),
    saved: pick('已保存', 'Saved', '保存済み'),
    save: pick('保存档案', 'Save profile', '設定を保存'),
    discard: pick('放弃更改', 'Discard edits', '変更を破棄'),
    noAgents: pick('当前工作区没有可用的 Agent。', 'No agents in this workspace.', 'このワークスペースには Agent がありません。'),
    readOnly: pick('只读。需要当前工作区的编辑权限。', 'Read only. Workspace edit access is required.', '読み取り専用です。ワークスペースの編集権限が必要です。'),
    effective: pick('当前生效的设置', 'Effective settings', '現在の設定'),
    instructions: pick('指令', 'Instructions', '指示'),
    saveFailed: pick('保存失败，已保留草稿。请检查权限或重新加载档案。', 'Save failed. Your draft is intact. Check access or reload the profile.', '保存できませんでした。下書きは保持されています。権限を確認してください。'),
    conflict: pick('档案已在别处更新。请先核对最新设置。', 'This profile changed elsewhere. Review the latest settings first.', '設定が他の場所で更新されました。最新の設定を確認してください。'),
    capabilities: pick('技能和插件', 'Skills and plugins', 'スキルとプラグイン'),
    unsupportedBindings: pick('未提供绑定信息', 'Bindings unavailable', '設定を取得できません'),
    enabled: pick('已启用', 'Enabled', '有効'),
    disabled: pick('已停用', 'Disabled', '無効'),
    disable: pick('停用', 'Disable', '無効にする'),
    enable: pick('启用', 'Enable', '有効にする'),
    apply: pick('确认更改绑定', 'Apply binding change', '変更を適用'),
    cancel: pick('取消', 'Cancel', 'キャンセル'),
    bindingFailed: pick('未能确认绑定状态。请刷新后重试。', 'Could not confirm the binding. Refresh before trying again.', '設定を確認できません。再読み込みしてください。'),
  };
}

const labels = [resourceLabels(0), resourceLabels(1), resourceLabels(2)];

export function useResourceLabels() {
  const language = useTranslation().i18n?.language ?? 'zh-CN';
  return labels[language.startsWith('zh') ? 0 : language.startsWith('ja') ? 2 : 1];
}
