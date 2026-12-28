import { useTranslation } from 'react-i18next';

export function usePersonalSidebarLabels() {
  const { i18n } = useTranslation();
  const lang = i18n?.language ?? 'zh-CN';
  const label = (zh: string, en: string, ja: string) => lang.startsWith('zh') ? zh : lang.startsWith('ja') ? ja : en;
  return {
    heading: label('个人标签', 'Personal tabs', '個人タブ'),
    manage: label('管理个人标签', 'Manage personal tabs', '個人タブを管理'),
    profile: label('当前账户的所有项目', 'All projects in this profile', 'このアカウントの全プロジェクト'),
    project: label('仅当前项目', 'Current project only', '現在のプロジェクトのみ'),
    confirm: label('确认侧栏更改', 'Review sidebar change', 'サイドバーの変更を確認'),
    allow: label('确认', 'Allow', '許可'),
    deny: label('拒绝', 'Decline', '拒否'),
    install: label('安装', 'Install', '追加'),
    remove: label('移除', 'Remove', '削除'),
    reorder: label('排序', 'Reorder', '並べ替え'),
    order: label('顺序', 'Order', '表示順'),
    disable: label('停用', 'Disable', '無効化'),
    disabled: label('已停用', 'Disabled', '無効'),
    rollback: label('撤销', 'Undo', '元に戻す'),
    recovery: label('已停用。请撤销更改或安装兼容版本。', 'Disabled. Undo or install a compatible version.', '無効です。元に戻すか互換版を追加してください。'),
    duplicate: label('标识重复，请移除冲突项。', 'Duplicate ID. Remove the conflicting tab.', 'ID が重複しています。該当タブを削除してください。'),
    invalid: label('已跳过损坏的标签。', 'Skipped damaged tabs.', '破損したタブを除外しました。'),
    failed: label('无法确认更改，请重试。', 'Change unverified. Try again.', '変更を確認できません。再試行してください。'),
    expired: label('请求已过期，请重新申请。', 'Request expired. Request it again.', '期限切れです。再度リクエストしてください。'),
    empty: label('暂无待查看的会话', 'No sessions to show', '表示できるセッションはありません'),
    review: label('待审核', 'Review', 'レビュー'),
    activity: label('运行动态', 'Activity', '実行状況'),
    approval: label('待确认', 'Needs approval', '承認待ち'),
    running: label('运行中', 'Running', '実行中'),
    finished: label('已结束', 'Ended', '終了'),
    runFailed: label('失败', 'Failed', '失敗'),
    unread: label('未读', 'Unread', '未読'),
    unavailable: label('无法显示此标签', 'Tab unavailable', 'このタブを表示できません'),
    modes: {
      muse: label('专注助理', 'Assistant', 'アシスタント'),
      studio: label('工作台', 'Studio', 'スタジオ'),
      'grok-bots': label('专员名册', 'Bots', 'ボット'),
    },
    permissions: {
      'read:approvals': label('查看待审批项及会话标题', 'Read pending approvals and chat titles', '承認待ち項目とチャット名を表示'),
      'read:runs': label('查看运行状态及会话标题', 'Read run status and chat titles', '実行状況とチャット名を表示'),
      'badge:approval_requested': label('新审批请求显示未读标记', 'Badge on new approval requests', '承認依頼時に未読を表示'),
      'badge:run_finished': label('当前对话运行结束时显示未读标记', 'Badge when the active chat run ends', '現在のチャットの実行終了時に未読を表示'),
    },
  };
}
