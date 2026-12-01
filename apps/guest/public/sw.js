self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = { title: 'TableFlow Update', body: 'Your order or bill has an update.' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    data.body = event.data.text() || data.body;
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag || 'tableflow-update',
      renotify: true,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/'));
});
