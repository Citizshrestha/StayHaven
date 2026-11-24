import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isMessageNotification,
  isWaiterCallNotification,
  resolveMessageChatTarget,
} from '../src/shared/utils/notificationChatTarget.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...segments) => fs.readFileSync(path.join(root, ...segments), 'utf8');

test('direct message notification resolves to the sender direct chatbox', () => {
  const notif = {
    type: 'message',
    title: 'New message from Chef Ram',
    message: 'Order #4 is ready',
    sender: { _id: 'u-chef-1', fullname: 'Chef Ram', companyRole: 'chief' },
    payload: { channel: 'direct', messageId: 'm-1', senderId: 'u-chef-1', senderName: 'Chef Ram' },
  };
  assert.equal(isMessageNotification(notif), true);
  assert.equal(isWaiterCallNotification(notif), false);
  assert.deepEqual(resolveMessageChatTarget(notif), {
    type: 'direct',
    contact: {
      _id: 'u-chef-1',
      fullname: 'Chef Ram',
      profilePicture: null,
      companyRole: 'chief',
    },
  });
});

test('legacy direct message notification without senderId still extracts sender name for lookup', () => {
  const notif = {
    type: 'message',
    title: 'New message from Sita Reception',
    message: 'Guest arrived early',
    payload: { channel: 'direct', messageId: 'm-legacy' },
  };
  assert.equal(isMessageNotification(notif), true);
  assert.deepEqual(resolveMessageChatTarget(notif), {
    type: 'direct',
    contact: {
      fullname: 'Sita Reception',
      profilePicture: null,
      companyRole: '',
    },
  });
});

test('team channel message notification resolves to the respective channel chatbox', () => {
  const byPayload = {
    type: 'message',
    title: 'Daemon in #Kitchen',
    message: 'Need extra momos',
    payload: { channel: 'chef', messageId: 'm-2' },
  };
  assert.equal(isMessageNotification(byPayload), true);
  assert.deepEqual(resolveMessageChatTarget(byPayload), {
    type: 'channel',
    channel: 'chef',
  });

  const byTitleOnly = {
    type: 'message',
    title: 'Brandy in #Waiters',
    message: 'Table 3 ready',
  };
  assert.deepEqual(resolveMessageChatTarget(byTitleOnly), {
    type: 'channel',
    channel: 'waiter',
  });
});

test('guest channel message notification resolves to guest-scoped chatbox', () => {
  const guestNotif = {
    type: 'message',
    title: 'Aarav · Room Service',
    message: 'Can I get extra pillows?',
    payload: { channel: 'room-service', messageId: 'm-3', guestUser: 'guest-99', senderName: 'Aarav' },
  };
  assert.equal(isMessageNotification(guestNotif), true);
  assert.deepEqual(resolveMessageChatTarget(guestNotif), {
    type: 'direct',
    contact: {
      _id: 'guest-99',
      fullname: 'Aarav',
      profilePicture: null,
      companyRole: 'guest',
      guestChannel: 'room-service',
    },
  });
});

test('waiter call and order notifications are not misclassified as message notifications', () => {
  const waiterCall = {
    type: 'waiter_call',
    message: 'medium priority request from Table 1',
    callId: 'call-1',
  };
  assert.equal(isWaiterCallNotification(waiterCall), true);
  assert.equal(isMessageNotification(waiterCall), false);

  const orderNotif = {
    type: 'order_ready',
    orderId: 'ord-4',
    orderNumber: 4,
    status: 'ready',
    message: 'Order #4 is ready for pickup',
  };
  assert.equal(isMessageNotification(orderNotif), false);
  assert.equal(isWaiterCallNotification(orderNotif), false);
});

test('Waiter, Kitchen, HotelAdmin, and Reception dashboards wire message notifications to MessagingPanel initialChat', () => {
  const notifPanel = read('src', 'features', 'staff', 'waiter', 'pages', 'NotificationPanel.jsx');
  const rightPanel = read('src', 'features', 'staff', 'waiter', 'pages', 'RightPanel.jsx');
  const waiterDash = read('src', 'features', 'staff', 'waiter', 'pages', 'WaiterDashboard.jsx');
  const kitchenDash = read('src', 'features', 'staff', 'kitchen', 'pages', 'KitchenDashboard.jsx');
  const hotelAdminDash = read('src', 'features', 'staff', 'hotel-admin', 'pages', 'HoteladminDashboard.jsx');
  const receptionDash = read('src', 'features', 'staff', 'reception', 'pages', 'ReceptionDashboard.jsx');
  const messagingPanel = read('src', 'shared', 'components', 'MessagingPanel.jsx');

  assert.match(notifPanel, /Open Chat/);
  assert.match(notifPanel, /isMessageNotification/);
  assert.match(rightPanel, /onNotificationClick/);
  assert.match(waiterDash, /initialChat=\{messagingTarget\}/);
  assert.match(kitchenDash, /initialChat=\{messagingTarget\}/);
  assert.match(hotelAdminDash, /initialChat=\{messagingTarget\}/);
  assert.match(receptionDash, /initialChat=\{state\.messageTarget\}/);
  assert.match(messagingPanel, /initialChat = null/);
});
