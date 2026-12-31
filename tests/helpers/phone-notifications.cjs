/** Stands in for the phone's notifications (native/notification-icons): post, change and remove them, and see what was asked of the phone. */
const { loader } = require('./load-typescript.cjs');

const NO_IMAGE = { image: null, stale: false };

function phoneNotifications() {
  const load = loader({}, {});
  const { notificationAppIcon, notificationCategoryIcon } = load('app/native/notification-app-icons.ts');
  const { pebbleIcon } = load('app/graphics/pebble-icons.ts');
  let active = [], nextKey = 1;
  const listeners = new Set(), actions = [], cleared = [];
  const changed = () => { for (const listener of [...listeners]) listener(''); };
  const newestFirst = () => [...active].sort((a, b) => b.postTime - a.postTime);

  const native = {
    ALL_NOTIFICATIONS: 0x7fffffff,
    readActiveNotifications: (limit = 50) => newestFirst().slice(0, limit),
    readActiveNotificationIcons: () => ({ icons: [], keys: [], stale: false }),
    readNotificationIconByKey: (key) => {
      const n = active.find((item) => item.key === key);
      return { icon: n ? pebbleIcon(notificationAppIcon(n.packageName, n.appName) ?? notificationCategoryIcon(n.category)).clone() : null, stale: false };
    },
    readNotificationLargeIcon: () => NO_IMAGE,
    readNotificationPicture: () => NO_IMAGE,
    readNotificationCustomView: () => NO_IMAGE,
    onAndroidNotificationsChanged: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    invokeNotificationAction: (key, index, settled) => { actions.push({ key, index, settled }); },
    clearNotifications: (keys) => { cleared.push(...keys); active = active.filter((n) => !keys.includes(n.key)); changed(); return true; },
    clearAllNotifications: () => { cleared.push('all'); active = []; changed(); return true; },
  };
  return {
    native, actions, cleared, listeners,
    /** Adds a notification; returns its key. */
    add(fields = {}) {
      const key = fields.key ?? `k${nextKey++}`;
      const text = fields.text ?? '';
      active.push({ key, packageName: 'net.whatsapp.WhatsApp', appName: 'WhatsApp', title: '', text, bigText: text, subText: '', infoText: '', summaryText: '',
        category: '4', lines: [], actions: [], postTime: Date.now() + nextKey, when: Date.now(), dismissLabel: 'Clear', ...fields });
      changed();
      return key;
    },
    call: (fields = {}) => ({ packageName: 'com.apple.mobilephone', appName: 'Phone', category: '1', title: 'Miriam', text: 'Incoming Call',
      actions: [{ index: 0, title: 'Answer', enabled: true }, { index: 1, title: 'Decline', enabled: true }], ...fields }),
    change(key, fields) { Object.assign(active.find((n) => n.key === key), fields); changed(); },
    remove(key) { active = active.filter((n) => n.key !== key); changed(); },
  };
}

module.exports = { phoneNotifications };
