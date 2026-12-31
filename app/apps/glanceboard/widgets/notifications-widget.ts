import type { GrayImage } from "../../../graphics/image";
import { truncateText } from "../../../graphics/textwrap";
import { onAndroidNotificationsChanged, openNotificationList, readActiveNotifications } from "../../../native/notification-icons";
import { lineStep } from "../../../ui/metrics";
import { isQuietNotification, notificationBody, notificationTitle } from "../../../ui/notification-groups";
import { glanceFont } from "../glance-font";
import type { GlanceWidget } from "../widget";

const PAD = 8;
const ENTRY_GAP = 6;
const MAX_ENTRIES = 8;

/** The newest notifications: who and what, two lines each, as many as fit. */
export class NotificationsWidget implements GlanceWidget {
  private stops: (() => void)[] = [];

  start(requestRender: () => void): void {
    this.stop();
    this.stops = [onAndroidNotificationsChanged(requestRender), openNotificationList()];
  }

  stop(): void {
    for (const stop of this.stops.splice(0)) stop();
  }

  paint(image: GrayImage): void {
    const medium = glanceFont.medium();
    const small = glanceFont.small();
    const width = image.width - 2 * PAD;
    const entries = readActiveNotifications().filter((notification) => !isQuietNotification(notification))
      .sort((a, b) => b.postTime - a.postTime).slice(0, MAX_ENTRIES);
    if (!entries.length) {
      image.drawText(small, PAD, PAD, "No notifications", 140);
      return;
    }
    const entryHeight = medium.lineHeight + lineStep(small);
    let y = PAD;
    for (const notification of entries) {
      if (y + entryHeight > image.height) break;
      const title = notificationTitle(notification);
      image.drawText(medium, PAD, y, truncateText(medium, title, width), 230);
      const body = notificationBody(notification).replace(/\s+/g, " ").trim();
      image.drawText(small, PAD, y + medium.lineHeight, truncateText(small, body === title ? notification.appName : body, width), 165);
      y += entryHeight + ENTRY_GAP;
    }
  }
}
