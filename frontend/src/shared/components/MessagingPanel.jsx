/**
 * MessagingPanel - Facebook Messenger Style Chat & Calls
 * 
 * Features:
 * - Recent Chats tab (conversations sorted by latest message time)
 * - Real-time messaging via Socket.io
 * - Direct messages & channel-based chats
 * - Voice call initiation & management
 * - Contact list with online indicators
 * - Typing indicators shown in chat header
 * - Blue double-tick for read messages, gray for sent
 * - Unread message counts
 * - Conversation actions: Delete, Archive, Mark Unread, Mute
 * - Mobile-friendly 3-dot menu
 * - Dark mode support
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { toast } from 'react-toastify';
import { useConfirm } from '../../core/hooks/useConfirm';
import {
    MessageCircle, X, Search, Send, Phone, PhoneOff, PhoneIncoming,
    ArrowLeft, Mic, MicOff, Volume2, VolumeX, Users, User, Loader2,
    CheckCheck, Check, MoreVertical, Video, Clock, Smile, Trash2,
    Archive, BellOff, Bell, MailOpen
} from 'lucide-react';
import { useSocket } from '../../core/context/SocketContext';
import { useStaffAuth } from '../../core/context/StaffAuthContext';
import { getActiveHotelId } from '../../core/utils/authSession';
import { useTheme } from '../../core/hooks/useTheme';
import * as messagingApi from '../../core/api/services/messaging.service';
import EmojiPicker from './EmojiPicker';
import {
    startDialTone, stopDialTone, startRingTone, stopRingTone,
    playConnectedSound, playEndedSound, stopAllCallSounds,
    unlockAudio,
} from '../utils/callSounds';
import webrtcManager from '../utils/webrtcManager';
import './MessagingPanel.css';

// Avatar color palette
const AVATAR_COLORS = [
    '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#ef4444',
    '#f97316', '#eab308', '#22c55e', '#14b8a6', '#06b6d4',
    '#3b82f6', '#0ea5e9',
];

const getAvatarColor = (name) => {
    let hash = 0;
    for (let i = 0; i < (name || '').length; i++) {
        hash = ((hash << 5) - hash) + name.charCodeAt(i);
        hash = hash & hash;
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
};

const getInitials = (name) => {
    return (name || 'U').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
};

const formatTime = (dateStr) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now - d;
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m`;

    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h`;

    if (d.toDateString() === new Date(now - 86400000).toDateString()) return 'Yesterday';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const formatMessageTime = (dateStr) => {
    if (!dateStr) return '';
    return new Date(dateStr).toLocaleTimeString('en-US', {
        hour: 'numeric', minute: '2-digit', hour12: true
    });
};

const formatCallDuration = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
};

/**
 * ContactAvatar - Reusable avatar component
 */
const ContactAvatar = ({ contact, size = 42 }) => {
    const bgColor = getAvatarColor(contact?.fullname || contact?.name);
    const pic = contact?.profilePicture;
    const initials = getInitials(contact?.fullname || contact?.name);

    return (
        <div
            className="msg-contact-avatar"
            style={{ width: size, height: size, background: bgColor, fontSize: size * 0.35 }}
        >
            {pic ? (
                <img src={pic} alt={contact?.fullname || contact?.name} />
            ) : (
                initials
            )}
        </div>
    );
};

/**
 * MessageBubble - Individual message display
 * Shows timestamp on every message, blue double-tick for read, gray check for sent
 */
const MessageBubble = ({ message, isSent, isChannel = false }) => {
    if (message.messageType === 'call_request') {
        const iconClass = message.callStatus === 'missed' || message.callStatus === 'declined'
            ? 'missed'
            : message.callStatus === 'answered' || message.callStatus === 'ended'
                ? 'answered'
                : 'outgoing';

        const callLabel = message.callStatus === 'missed' ? 'Missed Call'
            : message.callStatus === 'declined' ? 'Declined'
                : message.callStatus === 'answered' ? 'Call Connected'
                    : message.callStatus === 'ended' ? `Call Ended`
                        : 'Calling...';

        return (
            <div className="msg-call-bubble" style={{ alignSelf: isSent ? 'flex-end' : 'flex-start' }}>
                <div className={`msg-call-icon ${iconClass}`}>
                    {message.callStatus === 'missed' || message.callStatus === 'declined'
                        ? <PhoneOff size={18} />
                        : <Phone size={18} />
                    }
                </div>
                <div className="msg-call-info">
                    <h4>{callLabel}</h4>
                    <p>
                        {message.callDuration > 0 && formatCallDuration(message.callDuration)}
                        {' '}{formatMessageTime(message.createdAt)}
                    </p>
                </div>
            </div>
        );
    }

    if (message.messageType === 'system') {
        return (
            <div className="msg-system">
                <span>{message.content}</span>
            </div>
        );
    }

    return (
        <div className={`msg-bubble-wrapper ${isSent ? 'sent' : 'received'}`}>
            {!isSent && (
                <div
                    className="msg-bubble-avatar"
                    style={{ background: getAvatarColor(message.sender?.fullname) }}
                >
                    {getInitials(message.sender?.fullname)}
                </div>
            )}
            <div>
                {/* Show sender name in channel group chats (not in DMs, not for own messages) */}
                {isChannel && !isSent && message.sender?.fullname && (
                    <div style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: getAvatarColor(message.sender.fullname),
                        marginBottom: 2,
                        marginLeft: 2,
                    }}>
                        {message.sender.fullname}
                    </div>
                )}
                <div className="msg-bubble">
                    {message.content}
                </div>
                <div className="msg-bubble-time">
                    {formatMessageTime(message.createdAt)}
                    {isSent && (
                        message.isRead
                            ? <CheckCheck size={13} style={{ color: '#3b82f6' }} />
                            : <Check size={13} style={{ opacity: 0.5 }} />
                    )}
                </div>
            </div>
        </div>
    );
};

/**
 * CallModal - Voice call UI with sound effects
 */
const CallModal = ({ call, onAnswer, onDecline, onEnd, onRetryMic }) => {
    const [duration, setDuration] = useState(0);
    const [isMuted, setIsMuted] = useState(false);
    const [isSpeaker, setIsSpeaker] = useState(true);
    const [isRetryingMic, setIsRetryingMic] = useState(false);
    const timerRef = useRef(null);

    // Sound management based on call status.
    useEffect(() => {
        if (call.status === 'ringing') {
            if (call.direction === 'incoming') {
                stopDialTone();
                startRingTone();
            } else {
                stopRingTone();
                startDialTone();
            }
        } else if (call.status === 'answered') {
            stopAllCallSounds();
            playConnectedSound();
        } else if (call.status === 'ended' || call.status === 'declined' || call.status === 'missed') {
            stopAllCallSounds();
            playEndedSound();
        }

        // Cleanup: stop looping tones when effect re-runs or component unmounts
        return () => {
            stopAllCallSounds();
        };
    }, [call.status, call.direction]);

    // Timer for connected call
    useEffect(() => {
        if (call.status === 'answered') {
            timerRef.current = setInterval(() => setDuration(d => d + 1), 1000);
        } else {
            setDuration(0);
        }
        return () => {
            if (timerRef.current) clearInterval(timerRef.current);
        };
    }, [call.status]);

    const isIncoming = call.direction === 'incoming';

    const getStatusLabel = () => {
        if (call.status === 'ringing') return isIncoming ? 'Incoming call...' : 'Calling...';
        if (call.status === 'answered') {
            if (call.connectionState === 'reconnecting') return 'Reconnecting audio...';
            if (call.connectionState === 'connecting') return 'Connecting audio...';
            return 'Connected';
        }
        if (call.status === 'declined') return 'Call Declined';
        if (call.status === 'missed') return isIncoming ? 'Missed Call' : 'No Answer';
        if (call.status === 'ended') return 'Call Ended';
        return '';
    };

    return (
        <div className="msg-call-overlay">
            <div className="msg-call-modal">
                <div className={`msg-call-avatar ${call.status === 'ringing' ? 'ringing' : ''}`}>
                    {call.contact?.profilePicture ? (
                        <img src={call.contact.profilePicture} alt={call.contact.fullname} />
                    ) : (
                        getInitials(call.contact?.fullname)
                    )}
                </div>
                <h2 className="msg-call-name">{call.contact?.fullname || 'Unknown'}</h2>
                {call.contact?.role && (
                    <p style={{ fontSize: 13, opacity: 0.7, margin: '2px 0 0', textTransform: 'capitalize' }}>
                        {call.contact.role === 'chief' ? 'Kitchen Staff' : call.contact.role}
                    </p>
                )}
                <p className="msg-call-label">
                    {getStatusLabel()}
                </p>

                {call.status === 'answered' && call.micWarning && (
                    <div style={{
                        fontSize: 11,
                        color: '#fcd34d',
                        background: 'rgba(245, 158, 11, 0.16)',
                        border: '1px solid rgba(251, 191, 36, 0.3)',
                        borderRadius: 8,
                        padding: '6px 10px 8px',
                        margin: '6px auto 2px',
                        maxWidth: 240,
                        lineHeight: 1.35,
                    }}>
                        <p style={{ margin: 0 }}>{call.micWarning}</p>
                        {typeof onRetryMic === 'function' && (
                            <button
                                type="button"
                                disabled={isRetryingMic}
                                onClick={async () => {
                                    setIsRetryingMic(true);
                                    try { await onRetryMic(); } finally { setIsRetryingMic(false); }
                                }}
                                style={{
                                    marginTop: 6,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 5,
                                    padding: '4px 12px',
                                    fontSize: 11,
                                    fontWeight: 600,
                                    color: '#fff',
                                    background: '#f59e0b',
                                    border: 'none',
                                    borderRadius: 999,
                                    cursor: 'pointer',
                                    opacity: isRetryingMic ? 0.6 : 1,
                                }}
                            >
                                {isRetryingMic
                                    ? <Loader2 size={12} className="msg-spin" />
                                    : <Mic size={12} />}
                                {isRetryingMic ? 'Retrying…' : 'Retry Mic'}
                            </button>
                        )}
                    </div>
                )}

                {call.status === 'answered' && (
                    <div className="msg-call-timer">
                        {formatCallDuration(duration)}
                    </div>
                )}

                <div className="msg-call-actions">
                    {call.status === 'ringing' && isIncoming && (
                        <>
                            <button className="msg-call-btn decline" onClick={onDecline} title="Decline">
                                <PhoneOff size={22} />
                            </button>
                            <button className="msg-call-btn accept" onClick={onAnswer} title="Accept">
                                <Phone size={22} />
                            </button>
                        </>
                    )}

                    {call.status === 'ringing' && !isIncoming && (
                        <button className="msg-call-btn decline" onClick={() => onEnd(0)} title="Cancel Call">
                            <PhoneOff size={22} />
                        </button>
                    )}

                    {call.status === 'answered' && (
                        <>
                            <button
                                className={`msg-call-btn mute ${isMuted ? 'active' : ''}`}
                                onClick={() => {
                                    const nextMuted = !isMuted;
                                    setIsMuted(nextMuted);
                                    webrtcManager.setMuted(nextMuted);
                                }}
                                title={isMuted ? 'Unmute Microphone' : 'Mute Microphone'}
                            >
                                {isMuted ? <MicOff size={20} /> : <Mic size={20} />}
                            </button>
                            <button className="msg-call-btn decline" onClick={() => onEnd(duration)} title="End Call">
                                <PhoneOff size={22} />
                            </button>
                            <button
                                className={`msg-call-btn speaker ${isSpeaker ? 'active' : ''}`}
                                onClick={() => {
                                    const nextSpeaker = !isSpeaker;
                                    setIsSpeaker(nextSpeaker);
                                    webrtcManager.setSpeaker(nextSpeaker);
                                }}
                                title={isSpeaker ? 'Mute Speaker' : 'Unmute Speaker'}
                            >
                                {isSpeaker ? <Volume2 size={20} /> : <VolumeX size={20} />}
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

/**
 * Main MessagingPanel Component
 */
// Mirrors the server's channel access rules so people only see channels they can use.
const MANAGEMENT = ['owner', 'hoteladmin', 'manager', 'superadmin'];
const CHANNEL_TEAMS = {
    waiter: ['waiter', 'chief', 'chef', 'kitchen', 'receptionist'],
    chef: ['chief', 'chef', 'kitchen', 'waiter', 'receptionist'],
    receptionist: ['receptionist'],
    reception: ['receptionist'],
    'room-service': ['waiter', 'chief', 'chef', 'kitchen', 'receptionist'],
};
const canUseMessagingChannel = (role, channel) => channel === 'all' || MANAGEMENT.includes(role) || (CHANNEL_TEAMS[channel] || []).includes(role);

// On phones the panel fills the screen. When the keyboard opens, most mobile
// browsers shrink only the *visible* area and scroll the page, which pushes
// the chat header off the top. Pin the panel to the visible area instead so
// the header stays put and the input sits right above the keyboard.
const PHONE_QUERY = '(max-width: 480px)';
function useFitVisibleScreen(ref, active) {
    useEffect(() => {
        const el = ref.current;
        const vv = typeof window !== 'undefined' ? window.visualViewport : null;
        if (!el || !vv || !active) return undefined;
        const phone = window.matchMedia(PHONE_QUERY);
        const fit = () => {
            if (!phone.matches) {
                el.style.removeProperty('top');
                el.style.removeProperty('height');
                el.style.removeProperty('bottom');
                return;
            }
            el.style.top = `${vv.offsetTop}px`;
            el.style.height = `${vv.height}px`;
            el.style.bottom = 'auto';
        };
        fit();
        vv.addEventListener('resize', fit);
        vv.addEventListener('scroll', fit);
        phone.addEventListener?.('change', fit);
        return () => {
            vv.removeEventListener('resize', fit);
            vv.removeEventListener('scroll', fit);
            phone.removeEventListener?.('change', fit);
            el.style.removeProperty('top');
            el.style.removeProperty('height');
            el.style.removeProperty('bottom');
        };
    }, [ref, active]);
}

const MessagingPanel = ({
    isOpen,
    onToggle,
    defaultRecipient = null,
    initialChat = null,
    showFab = true
}) => {
    const [confirm, confirmDialog] = useConfirm();
    const { isDark } = useTheme();
    const { subscribe, emit, isConnected } = useSocket();

    let staffUser = null;
    let activeProperty = null;
    try {
        const auth = useStaffAuth();
        staffUser = auth?.staffUser;
        activeProperty = auth?.activeProperty;
    } catch { /* guest/public context */ }

    // State
    const [activeTab, setActiveTab] = useState('chats'); // chats | contacts | channels
    const [contacts, setContacts] = useState({ waiters: [], chefs: [], receptionists: [], managers: [], other: [] });
    const [conversations, setConversations] = useState([]);
    const [activeChat, setActiveChat] = useState(null); // { type: 'direct'|'channel', contact, channel }
    const [messages, setMessages] = useState([]);
    const [messageInput, setMessageInput] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [isLoadingContacts, setIsLoadingContacts] = useState(false);
    const [isLoadingConversations, setIsLoadingConversations] = useState(false);
    const [isLoadingMessages, setIsLoadingMessages] = useState(false);
    const [isSending, setIsSending] = useState(false);
    const [unreadCount, setUnreadCount] = useState(0);
    const [typingUsers, setTypingUsers] = useState([]);
    const [activeCall, setActiveCall] = useState(null);
    const [showEmojiPicker, setShowEmojiPicker] = useState(false);
    const [activeConvMenu, setActiveConvMenu] = useState(null); // Track which conversation menu is open
    const [mutedConversations, setMutedConversations] = useState(new Set()); // Track muted conversations
    const [channelTypingUsers, setChannelTypingUsers] = useState({}); // { channelId: [{ userId, fullname }] }
    const [onlineUserIds, setOnlineUserIds] = useState(() => new Set());

    const messagesEndRef = useRef(null);
    const panelRef = useRef(null);
    useFitVisibleScreen(panelRef, isOpen);
    const inputRef = useRef(null);
    const typingTimeoutRef = useRef(null);
    const webrtcStartedRef = useRef(null); // tracks callId for which WebRTC was started
    const activeCallRef = useRef(null);
    const activeChatRef = useRef(null);
    const loadConversationsRef = useRef(null);
    const cancelledCallPendingRef = useRef(false); // tracks cancel clicked before initiateCall REST returns
    const pendingOfferRef = useRef(null); // buffers webrtc-offer if it arrives before callee answers
    const answeringCallRef = useRef(null); // tracks callId currently being answered (double-click guard)
    const currentUserId = staffUser?._id;
    const staffRole = staffUser?.role?.name || staffUser?.companyRole || staffUser?.role;
    const hotelId = useMemo(() => {
        if (activeProperty?._id) return activeProperty._id;
        if (typeof activeProperty === 'string' && activeProperty) return activeProperty;
        const firstAssigned = staffUser?.assignedProperties?.[0];
        if (firstAssigned?._id) return firstAssigned._id;
        if (typeof firstAssigned === 'string' && firstAssigned) return firstAssigned;
        return getActiveHotelId();
    }, [activeProperty, staffUser]);

    // Load contacts
    const loadContacts = useCallback(async () => {
        if (!currentUserId && !hotelId) return;
        setIsLoadingContacts(true);
        try {
            const res = await messagingApi.getContacts(hotelId);
            if (res?.success) {
                setContacts(res.contacts || {});
            }
        } catch (err) {
            console.error('Failed to load contacts:', err);
        } finally {
            setIsLoadingContacts(false);
        }
    }, [currentUserId, hotelId]);

    // Load recent conversations
    const loadConversations = useCallback(async () => {
        if (!currentUserId && !hotelId) return;
        setIsLoadingConversations(true);
        try {
            const res = await messagingApi.getConversations(hotelId);
            if (res?.success) {
                setConversations(res.data || []);
                // Calculate total unread
                const total = (res.data || []).reduce((sum, c) => sum + (c.unreadCount || 0), 0);
                setUnreadCount(total);
            }
        } catch (err) {
            console.error('Failed to load conversations:', err);
        } finally {
            setIsLoadingConversations(false);
        }
    }, [currentUserId, hotelId]);

    // Load messages for current chat
    const loadMessages = useCallback(async () => {
        if (!activeChat || (!currentUserId && !hotelId)) return;
        setIsLoadingMessages(true);
        try {
            const params = { hotelId, limit: 50 };
            if (activeChat.type === 'direct' && activeChat.contact?._id) {
                if (activeChat.contact.guestChannel) {
                    params.channel = activeChat.contact.guestChannel;
                    params.guestUser = activeChat.contact._id;
                } else {
                    params.channel = 'direct';
                    params.recipientId = activeChat.contact._id;
                }
            } else if (activeChat.type === 'channel') {
                params.channel = activeChat.channel;
            }
            const res = await messagingApi.getMessages(params);
            if (res?.success) {
                setMessages(res.data || []);
            }
        } catch (err) {
            console.error('Failed to load messages:', err);
        } finally {
            setIsLoadingMessages(false);
        }
    }, [activeChat, currentUserId, hotelId]);

    // Mark messages read
    const markRead = useCallback(async () => {
        if (!activeChat || (!currentUserId && !hotelId)) return;
        try {
            if (activeChat.type === 'channel') {
                await messagingApi.markMessagesRead({ channel: activeChat.channel, hotelId });
            } else if (activeChat.type === 'direct') {
                const unreadIds = messages
                    .filter(m => !m.isRead && m.sender?._id !== currentUserId)
                    .map(m => m._id);
                if (unreadIds.length > 0) {
                    await messagingApi.markMessagesRead({ messageIds: unreadIds, hotelId });
                    // Update local messages to show as read
                    setMessages(prev => prev.map(m =>
                        unreadIds.includes(m._id) ? { ...m, isRead: true } : m
                    ));
                }
            }
        } catch (err) {
            console.error('Failed to mark read:', err);
        }
    }, [activeChat, messages, currentUserId, hotelId]);

    // Load data on open
    useEffect(() => {
        if (isOpen && (currentUserId || hotelId)) {
            loadConversations();
            loadContacts();
        }
    }, [isOpen, currentUserId, hotelId, loadConversations, loadContacts]);

    // Clear search when switching to Channels tab
    useEffect(() => {
        if (activeTab === 'channels') setSearchQuery('');
    }, [activeTab]);

    // Load messages when chat changes
    useEffect(() => {
        if (activeChat) {
            loadMessages();
        }
    }, [activeChat, loadMessages]);

    // Mark read when viewing messages
    useEffect(() => {
        if (messages.length > 0 && activeChat) {
            const hasUnread = messages.some(m => !m.isRead && m.sender?._id !== currentUserId);
            if (hasUnread) {
                markRead();
            }
        }
    }, [messages, activeChat, markRead, currentUserId]);

    const lastHandledChatReqRef = useRef(null);

    // Default recipient handling (opens from guest/staff view)
    useEffect(() => {
        if (defaultRecipient && isOpen) {
            setActiveChat({
                type: 'direct',
                contact: defaultRecipient,
            });
        }
    }, [defaultRecipient, isOpen]);

    // Deep-link from a message notification straight into its chatbox
    useEffect(() => {
        if (!initialChat || !isOpen) return;
        const reqKey = initialChat._reqId ?? initialChat;

        if (initialChat.type === 'channel' && initialChat.channel) {
            if (lastHandledChatReqRef.current === reqKey) return;
            lastHandledChatReqRef.current = reqKey;
            setActiveTab('channels');
            setActiveChat({ type: 'channel', channel: initialChat.channel });
            setMessages([]);
            setTypingUsers([]);
            return;
        }

        if (initialChat.type === 'direct' && initialChat.contact) {
            const target = initialChat.contact;
            const allContacts = Object.values(contacts || {}).flat();
            const findPartner = () => {
                if (target._id) {
                    const fromConv = conversations.find((c) => String(c.partner?._id) === String(target._id))?.partner;
                    const fromContact = allContacts.find((c) => String(c._id) === String(target._id));
                    return fromConv || fromContact || null;
                }
                if (target.fullname) {
                    const lower = target.fullname.trim().toLowerCase();
                    const fromConv = conversations.find((c) => String(c.partner?.fullname || '').trim().toLowerCase() === lower)?.partner;
                    const fromContact = allContacts.find((c) => String(c.fullname || '').trim().toLowerCase() === lower);
                    return fromConv || fromContact || null;
                }
                return null;
            };

            const matched = findPartner();
            const resolvedContact = matched
                ? {
                    ...matched,
                    ...target,
                    _id: target._id || matched._id,
                    fullname: target.fullname || matched.fullname,
                    profilePicture: target.profilePicture || matched.profilePicture || null,
                    guestChannel: target.guestChannel || matched.guestChannel,
                }
                : target;

            // If a legacy notification only had a name, wait for conversations/contacts to load
            // and re-match once they arrive so we can open the real thread with its _id.
            if (!resolvedContact._id) {
                if (lastHandledChatReqRef.current !== reqKey) {
                    setActiveTab('chats');
                    setActiveChat(null);
                }
                return;
            }

            if (lastHandledChatReqRef.current === reqKey) return;
            lastHandledChatReqRef.current = reqKey;
            setActiveTab('chats');
            setActiveChat({ type: 'direct', contact: resolvedContact });
            setMessages([]);
            setTypingUsers([]);
            return;
        }

        if (initialChat.type === 'list') {
            if (lastHandledChatReqRef.current === reqKey) return;
            lastHandledChatReqRef.current = reqKey;
            setActiveTab('chats');
            setActiveChat(null);
        }
    }, [initialChat, isOpen, conversations, contacts]);

    // Scroll to bottom on new messages
    useEffect(() => {
        if (messagesEndRef.current) {
            messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
        }
    }, [messages, typingUsers]);

    // Ask the server for a fresh presence snapshot whenever the socket connects
    // or reconnects. The join-time snapshot is emitted before this panel mounts
    // (or is missed across reconnects), so without this every contact shows
    // "Offline" until someone happens to toggle their status.
    useEffect(() => {
        if (isConnected && emit && hotelId) {
            emit('get-online-users', { hotelId });
        }
    }, [isConnected, emit, hotelId]);

    // Focus input when chat opens
    useEffect(() => {
        if (activeChat && inputRef.current) {
            setTimeout(() => inputRef.current?.focus(), 100);
        }
    }, [activeChat]);

    // Keep refs in sync so socket listeners never miss events during chat/conversation state updates
    useEffect(() => {
        activeCallRef.current = activeCall;
    }, [activeCall]);

    useEffect(() => {
        activeChatRef.current = activeChat;
    }, [activeChat]);

    useEffect(() => {
        loadConversationsRef.current = loadConversations;
    }, [loadConversations]);

    // Clean up any active call / audio resources when component unmounts or page unloads
    useEffect(() => {
        const handleBeforeUnload = () => {
            const call = activeCallRef.current;
            if (call?.id && emit) {
                emit('end-call', { callId: call.id, hotelId: call.hotelId || hotelId, duration: 0 });
            }
            webrtcManager.cleanup();
            stopAllCallSounds();
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            webrtcManager.cleanup();
            stopAllCallSounds();
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Helper callback for WebRTC connection status & fallback mic notices
    const handleWebrtcStatusChange = useCallback((patch) => {
        setActiveCall(prev => prev ? { ...prev, ...patch } : null);
    }, []);

    // Socket event listeners
    useEffect(() => {
        if (!subscribe) return;

        // A guest changed their photo: update their chat and conversation row.
        const unsubPhoto = subscribe('guest-photo', ({ userId, avatarUrl } = {}) => {
            if (!userId) return;
            const pic = avatarUrl || null;
            setConversations(prev => prev.map(c => (String(c.partner?._id) === String(userId)
                ? { ...c, partner: { ...c.partner, profilePicture: pic } } : c)));
            setActiveChat(prev => (prev?.contact && String(prev.contact._id) === String(userId)
                ? { ...prev, contact: { ...prev.contact, profilePicture: pic } } : prev));
        });
        const unsubOnline = subscribe('user-online', ({ userId } = {}) => {
            if (!userId) return;
            setOnlineUserIds(prev => { const n = new Set(prev); n.add(String(userId)); return n; });
        });
        const unsubOffline = subscribe('user-offline', ({ userId } = {}) => {
            if (!userId) return;
            setOnlineUserIds(prev => { const n = new Set(prev); n.delete(String(userId)); return n; });
        });
        const unsubOnlineList = subscribe('online-users', (users = []) => {
            setOnlineUserIds(new Set(users.map(u => String(u.userId || u._id)).filter(Boolean)));
        });
        const unsubNewMsg = subscribe('new-message', (msg) => {
            const currentChat = activeChatRef.current;
            if (currentChat) {
                // A private chat only ever shows private messages (or, for a guest,
                // that guest's thread) — never a channel post from the same person.
                const isDirectMatch = currentChat.type === 'direct'
                    && msg.channel === (currentChat.contact?.guestChannel || 'direct')
                    && (
                    (msg.sender?._id === currentChat.contact?._id) ||
                    (msg.sender?._id === currentUserId && msg.recipient === currentChat.contact?._id)
                );
                const isChannelMatch = currentChat.type === 'channel' && msg.channel === currentChat.channel;

                if (isDirectMatch || isChannelMatch) {
                    setMessages(prev => {
                        if (prev.some(m => m._id === msg._id)) return prev;
                        return [...prev, msg];
                    });
                    // Mark as read immediately (only messages from others)
                    if (msg.sender?._id !== currentUserId) {
                        messagingApi.markMessagesRead({ messageIds: [msg._id], hotelId }).catch(() => { });
                    }
                    setConversations(prev => prev.map(c => {
                        const matches = isChannelMatch
                            ? c.channel === msg.channel
                            : (c.partner?._id === msg.sender?._id || c.partner?._id === msg.recipient);
                        if (!matches) return c;
                        return {
                            ...c,
                            lastMessage: {
                                content: msg.content,
                                messageType: msg.messageType,
                                senderId: msg.sender?._id,
                                createdAt: msg.createdAt || new Date().toISOString(),
                                isRead: msg.sender?._id === currentUserId ? c.lastMessage?.isRead : true,
                            },
                        };
                    }));
                    return;
                }
            }
            // Otherwise increment unread and update conversations (only for messages from others)
            if (msg.sender?._id !== currentUserId) {
                setUnreadCount(prev => prev + 1);
            }
            // Refresh conversations list to show new message at top
            loadConversationsRef.current?.();
        });

        // Listen for read receipts so sent messages show blue double-tick
        const unsubReadReceipt = subscribe('messages-read', ({ messageIds, readBy } = {}) => {
            if (!Array.isArray(messageIds) || messageIds.length === 0) return;
            if (readBy !== currentUserId) {
                setMessages(prev => prev.map(m =>
                    messageIds.includes(m._id) ? { ...m, isRead: true } : m
                ));
            }
        });

        const unsubTyping = subscribe('user-typing', ({ userId, fullname, channel }) => {
            if (userId !== currentUserId) {
                if (channel && channel !== 'direct') {
                    // Channel typing: track per-channel
                    setChannelTypingUsers(prev => {
                        const existing = prev[channel] || [];
                        if (existing.some(u => u.userId === userId)) return prev;
                        return { ...prev, [channel]: [...existing, { userId, fullname }] };
                    });
                } else {
                    // DM typing
                    setTypingUsers(prev => {
                        if (prev.some(u => u.userId === userId)) return prev;
                        return [...prev, { userId, fullname }];
                    });
                }
            }
        });

        const unsubStopTyping = subscribe('user-stop-typing', ({ userId, channel }) => {
            if (channel && channel !== 'direct') {
                setChannelTypingUsers(prev => {
                    const existing = prev[channel] || [];
                    return { ...prev, [channel]: existing.filter(u => u.userId !== userId) };
                });
            } else {
                setTypingUsers(prev => prev.filter(u => u.userId !== userId));
            }
        });

        const unsubIncomingCall = subscribe('incoming-call', (data) => {
            // Don't show incoming call if we're the one who initiated it
            if (!data || String(data.sender?._id) === String(currentUserId)) return;

            const existingCall = activeCallRef.current;
            // Edge Case: User is already in an active or ringing call with someone else
            if (
                existingCall &&
                existingCall.status !== 'ended' &&
                existingCall.status !== 'declined' &&
                existingCall.status !== 'missed' &&
                String(existingCall.id) !== String(data._id)
            ) {
                const callHotelId = data.hotelId || hotelId;
                messagingApi.updateCallStatus(data._id, { callStatus: 'declined', hotelId: callHotelId }).catch(() => {});
                if (emit) {
                    emit('decline-call', { callId: data._id, hotelId: callHotelId });
                }
                return;
            }

            setActiveCall({
                id: data._id,
                hotelId: data.hotelId || hotelId,
                contact: {
                    _id: data.sender?._id,
                    fullname: data.sender?.fullname || 'Unknown',
                    profilePicture: data.sender?.profilePicture || null,
                    role: data.sender?.role || data.sender?.companyRole || '',
                },
                status: 'ringing',
                direction: 'incoming',
            });
        });

        const handleCallStatusChange = (data) => {
            if (!data) return;
            const incomingId = data._id || data.callId;
            setActiveCall(prev => {
                if (!prev) return prev;
                // Match by id if available, or accept if we have a pending call with no id yet
                if (prev.id && incomingId && String(prev.id) !== String(incomingId)) return prev;
                const newStatus = data.callStatus || data.status;
                if (!newStatus) return prev;

                if (newStatus === 'ended' || newStatus === 'declined' || newStatus === 'missed') {
                    webrtcManager.cleanup();
                    pendingOfferRef.current = null;
                    setTimeout(() => {
                        setActiveCall(curr => (curr && (!incomingId || String(curr.id) === String(incomingId)) ? null : curr));
                    }, 1800);
                    return { ...prev, status: newStatus };
                }

                const extra = (newStatus === 'answered' && !prev.startTime)
                    ? { startTime: Date.now(), connectionState: prev.connectionState || 'connecting' }
                    : {};
                return { ...prev, status: newStatus, id: incomingId || prev.id, ...extra };
            });
        };

        const unsubCallStatus = subscribe('call-status-update', handleCallStatusChange);
        const unsubCallAnswered = subscribe('call-answered', (data) => handleCallStatusChange({ _id: data?.callId || data?._id, callStatus: 'answered' }));
        const unsubCallDeclined = subscribe('call-declined', (data) => handleCallStatusChange({ _id: data?.callId || data?._id, callStatus: 'declined' }));
        const unsubCallEnded = subscribe('call-ended', (data) => handleCallStatusChange({ _id: data?.callId || data?._id, callStatus: 'ended' }));

        // ── WebRTC signaling listeners ─────────────────────
        const unsubWebrtcOffer = subscribe('webrtc-offer', async (data) => {
            if (!data?.callId || !data?.offer) return;
            const currentCall = activeCallRef.current;
            const effectiveHotelId = currentCall?.hotelId || hotelId;

            // If offer arrives slightly before callee's state is 'answered', buffer it and apply immediately once answered
            if (currentCall && String(currentCall.id) === String(data.callId) && currentCall.status === 'ringing') {
                pendingOfferRef.current = data;
                return;
            }

            try {
                webrtcManager.init({
                    emit,
                    hotelId: effectiveHotelId,
                    userId: currentUserId,
                    onStatusChange: handleWebrtcStatusChange,
                });
                await webrtcManager.handleOffer({ ...data, hotelId: effectiveHotelId });
            } catch (e) {
                console.error('WebRTC offer handling failed:', e);
            }
        });

        const unsubWebrtcAnswer = subscribe('webrtc-answer', async (data) => {
            try {
                await webrtcManager.handleAnswer(data);
            } catch (e) {
                console.error('WebRTC answer handling failed:', e);
            }
        });

        const unsubWebrtcIce = subscribe('webrtc-ice-candidate', async (data) => {
            try {
                await webrtcManager.handleIceCandidate(data);
            } catch (e) {
                console.error('WebRTC ICE candidate failed:', e);
            }
        });

        return () => {
            unsubOnline();
            unsubPhoto?.();
            unsubOffline();
            unsubOnlineList();
            unsubNewMsg();
            unsubReadReceipt();
            unsubTyping();
            unsubStopTyping();
            unsubIncomingCall();
            unsubCallStatus();
            unsubCallAnswered();
            unsubCallDeclined();
            unsubCallEnded();
            unsubWebrtcOffer();
            unsubWebrtcAnswer();
            unsubWebrtcIce();
        };
    }, [subscribe, emit, currentUserId, hotelId, handleWebrtcStatusChange]);

    // ── WebRTC: start call when outgoing call transitions to "answered" ──
    useEffect(() => {
        if (
            activeCall?.status === 'answered' &&
            activeCall?.direction === 'outgoing' &&
            activeCall?.id &&
            activeCall?.contact?._id
        ) {
            if (webrtcStartedRef.current === activeCall.id) return;
            webrtcStartedRef.current = activeCall.id;

            const effectiveHotelId = activeCall.hotelId || hotelId;
            webrtcManager.init({
                emit,
                hotelId: effectiveHotelId,
                userId: currentUserId,
                onStatusChange: handleWebrtcStatusChange,
            });
            webrtcManager.startCall({
                callId: activeCall.id,
                peerId: activeCall.contact._id,
                hotelId: effectiveHotelId,
            }).catch(e => console.error('WebRTC start failed:', e));
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeCall?.status, activeCall?.direction, activeCall?.id]);

    // Reset the WebRTC guard when the call is fully cleared
    useEffect(() => {
        if (!activeCall) {
            webrtcStartedRef.current = null;
            pendingOfferRef.current = null;
            answeringCallRef.current = null;
        }
    }, [activeCall]);

    // ── 30-second auto-timeout for unanswered calls ──
    useEffect(() => {
        if (activeCall?.status !== 'ringing') return;

        const timeout = setTimeout(() => {
            setActiveCall(prev => {
                if (!prev || prev.status !== 'ringing') return prev;
                webrtcManager.cleanup();
                const callHotelId = prev.hotelId || hotelId;
                if (prev.id) {
                    const newStatus = prev.direction === 'outgoing' ? 'ended' : 'missed';
                    messagingApi.updateCallStatus(prev.id, { callStatus: newStatus, hotelId: callHotelId }).catch(() => {});
                    if (emit) {
                        emit(newStatus === 'ended' ? 'end-call' : 'decline-call', {
                            callId: prev.id,
                            hotelId: callHotelId,
                        });
                    }
                    setTimeout(() => setActiveCall(null), 1500);
                    return { ...prev, status: newStatus };
                }
                return null;
            });
        }, 30_000);

        return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeCall?.status, activeCall?.id]);

    // Send message
    const sendMessage = async () => {
        if (!messageInput.trim() || !activeChat || isSending) return;

        const content = messageInput.trim();
        setMessageInput('');
        setShowEmojiPicker(false);
        setIsSending(true);

        // Stop typing
        if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current);
            emit('stop-typing', {
                hotelId,
                channel: activeChat.channel || 'direct',
                userId: currentUserId,
                recipientId: activeChat.type === 'direct' ? activeChat.contact?._id : undefined,
            });
        }

        try {
            const params = {
                content,
                hotelId,
                messageType: 'text',
            };

            if (activeChat.type === 'direct') {
                if (activeChat.contact?.guestChannel) {
                    params.channel = activeChat.contact.guestChannel;
                    params.guestUser = activeChat.contact._id;
                    params.recipientId = activeChat.contact._id;
                } else {
                    params.channel = 'direct';
                    params.recipientId = activeChat.contact?._id;
                }
            } else {
                params.channel = activeChat.channel;
                // Guest-facing channels (reception / room-service) are per-guest
                // threads. Scope a staff reply to the guest of the message being
                // replied to (the most recent one carrying a guestUser), so it
                // reaches that guest's device — never broadcast to every guest.
                if (activeChat.channel === 'reception' || activeChat.channel === 'room-service') {
                    const lastGuest = [...messages].reverse().find(m => m.guestUser)?.guestUser;
                    const gid = typeof lastGuest === 'object' ? lastGuest?._id : lastGuest;
                    if (gid) {
                        params.guestUser = gid;
                        params.recipientId = gid;
                    }
                }
            }

            const res = await messagingApi.sendMessage(params);
            if (res?.success && res.data) {
                setMessages(prev => {
                    if (prev.some(m => m._id === res.data._id)) return prev;
                    return [...prev, res.data];
                });
                // Refresh conversations list so this chat moves to top
                loadConversations();
            }
        } catch (err) {
            console.error('Failed to send message:', err);
            setMessageInput(content);
        } finally {
            setIsSending(false);
        }
    };

    // Handle typing
    const handleTyping = () => {
        if (!activeChat || !emit) return;

        const recipientId = activeChat.type === 'direct' ? activeChat.contact?._id : undefined;

        emit('typing', {
            hotelId,
            channel: activeChat.channel || 'direct',
            userId: currentUserId,
            fullname: staffUser?.fullname,
            recipientId,
        });

        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = setTimeout(() => {
            emit('stop-typing', {
                hotelId,
                channel: activeChat.channel || 'direct',
                userId: currentUserId,
                recipientId,
            });
        }, 2000);
    };

    const canVoiceCall = useCallback((contact) => {
        if (!contact?._id || String(contact._id) === String(currentUserId)) return false;
        if (contact.guestChannel) return false;
        const contactRole = String(contact.companyRole || contact.role || '').toLowerCase();
        return contactRole !== 'guest';
    }, [currentUserId]);

    // Initiate call
    const handleCall = async (contact) => {
        if (!contact?._id || !hotelId) return;
        // Prevent self-call, calling guests (ChatView has no WebRTC receiver), or double calls
        if (!canVoiceCall(contact)) return;
        if (activeCallRef.current) return;

        unlockAudio(); // Unlock AudioContext on user gesture so sounds work later
        cancelledCallPendingRef.current = false;

        // Pre-warm microphone on the user's click gesture so permission prompt
        // happens immediately and WebRTC offer is instant when callee answers
        webrtcManager.init({
            emit,
            hotelId,
            userId: currentUserId,
            onStatusChange: handleWebrtcStatusChange,
        });
        webrtcManager.getLocalStream().catch(() => {});

        // Ensure contact has role info for display
        const callContact = {
            _id: contact._id,
            fullname: contact.fullname,
            profilePicture: contact.profilePicture,
            role: contact.companyRole || contact.role || '',
        };

        setActiveCall({
            id: null,
            hotelId,
            contact: callContact,
            status: 'ringing',
            direction: 'outgoing',
        });

        try {
            const res = await messagingApi.initiateCall({
                recipientId: contact._id,
                channel: 'direct',
                hotelId,
            });
            if (res?.success && res.data?._id) {
                const createdId = res.data._id;
                const createdHotelId = res.data.hotel ? String(res.data.hotel) : hotelId;

                // Edge Case: Caller clicked Cancel BEFORE the initiateCall HTTP response returned!
                if (cancelledCallPendingRef.current) {
                    cancelledCallPendingRef.current = false;
                    webrtcManager.cleanup();
                    messagingApi.updateCallStatus(createdId, {
                        callStatus: 'ended',
                        callDuration: 0,
                        hotelId: createdHotelId,
                    }).catch(() => {});
                    if (emit) {
                        emit('end-call', { callId: createdId, hotelId: createdHotelId, duration: 0 });
                    }
                    setActiveCall(null);
                    return;
                }

                setActiveCall(prev => prev ? { ...prev, id: createdId, hotelId: createdHotelId } : null);
            } else {
                webrtcManager.cleanup();
                setActiveCall(null);
            }
        } catch (err) {
            console.error('Failed to initiate call:', err);
            webrtcManager.cleanup();
            setActiveCall(null);
        }
    };

    // Answer call + start WebRTC
    const handleAnswerCall = async () => {
        if (!activeCall?.id) return;
        const callId = activeCall.id;
        const callHotelId = activeCall.hotelId || hotelId;
        // Re-entry guard: a double-click on Accept must not run this flow twice
        if (answeringCallRef.current === callId) return;
        answeringCallRef.current = callId;
        unlockAudio(); // Unlock AudioContext on user gesture so sounds work later

        // Update local state first so incoming webrtc-offer knows call is answered
        setActiveCall(prev => prev ? {
            ...prev,
            status: 'answered',
            startTime: Date.now(),
            connectionState: 'connecting',
        } : null);

        // Notify the caller FIRST — before touching the microphone. getUserMedia
        // can block for seconds (permission prompt, slow device) and if it throws
        // the old ordering silently swallowed the accept signal, leaving the
        // caller stuck on "Calling..." while the callee sat on "Connecting audio...".
        // Socket emit and REST are two independent paths: the REST call makes the
        // SERVER emit call-status-update to both rooms, so either one alone is
        // enough to move the caller out of "Calling...".
        if (emit) {
            emit('answer-call', { callId, hotelId: callHotelId });
        }
        messagingApi.updateCallStatus(callId, { callStatus: 'answered', hotelId: callHotelId })
            .catch(err => console.error('Failed to persist answered call status:', err));

        try {
            // Pre-initialize WebRTC and pre-acquire local stream on user click gesture
            webrtcManager.init({
                emit,
                hotelId: callHotelId,
                userId: currentUserId,
                onStatusChange: handleWebrtcStatusChange,
            });
            await webrtcManager.getLocalStream();

            setActiveCall(prev => prev ? {
                ...prev,
                usingFallbackMic: webrtcManager.usingFallbackMic,
                micWarning: webrtcManager.micWarning,
            } : null);

            // If webrtc-offer already arrived before Answer finished, process it now
            if (pendingOfferRef.current && String(pendingOfferRef.current.callId) === String(callId)) {
                const buffered = pendingOfferRef.current;
                pendingOfferRef.current = null;
                await webrtcManager.handleOffer({ ...buffered, hotelId: callHotelId });
            }
        } catch (err) {
            // Mic setup failed, but the call is already accepted and the caller
            // was notified. The callee's webrtc-offer handler acquires its own
            // stream (with a silent-fallback on failure), so keep the modal up.
            console.error('Failed to set up audio after answering:', err);
        }
    };

    // Retry microphone after permission was granted in browser settings mid-call
    const handleRetryMic = async () => {
        const ok = await webrtcManager.retryMicrophone();
        if (ok) {
            setActiveCall(prev => prev
                ? { ...prev, usingFallbackMic: false, micWarning: null }
                : null);
        }
    };

    // Decline call
    const handleDeclineCall = async () => {
        if (!activeCall) return;
        const callId = activeCall.id;
        const callHotelId = activeCall.hotelId || hotelId;

        webrtcManager.cleanup();
        pendingOfferRef.current = null;

        if (!callId) {
            cancelledCallPendingRef.current = true;
            setActiveCall(null);
            return;
        }

        try {
            setActiveCall(prev => prev ? { ...prev, status: 'declined' } : null);
            if (emit) {
                emit('decline-call', { callId, hotelId: callHotelId });
            }
            await messagingApi.updateCallStatus(callId, { callStatus: 'declined', hotelId: callHotelId });
            setTimeout(() => setActiveCall(null), 1500);
        } catch (err) {
            console.error('Failed to decline call:', err);
            setActiveCall(null);
        }
    };

    // End call (also handles cancel before REST response)
    const handleEndCall = async (duration) => {
        if (!activeCall) return;
        const callId = activeCall.id;
        const callHotelId = activeCall.hotelId || hotelId;

        webrtcManager.cleanup();
        pendingOfferRef.current = null;

        // If no id yet (REST hasn't returned), flag cancellation so handleCall cleans it up on arrival
        if (!callId) {
            cancelledCallPendingRef.current = true;
            setActiveCall(null);
            return;
        }

        try {
            const safeDuration = Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : 0;
            setActiveCall(prev => prev ? { ...prev, status: 'ended' } : null);
            if (emit) {
                emit('end-call', { callId, hotelId: callHotelId, duration: safeDuration });
            }
            await messagingApi.updateCallStatus(callId, {
                callStatus: 'ended',
                callDuration: safeDuration,
                hotelId: callHotelId,
            });
            setTimeout(() => setActiveCall(null), 1500);
        } catch (err) {
            console.error('Failed to end call:', err);
            setActiveCall(null);
        }
    };

    // Open direct chat
    const openDirectChat = (contact) => {
        setActiveChat({ type: 'direct', contact });
        setMessages([]);
        setTypingUsers([]);
    };

    // Open channel chat
    const openChannelChat = (channel) => {
        setActiveChat({ type: 'channel', channel });
        setMessages([]);
        setTypingUsers([]);
    };

    // Handle conversation actions
    const handleDeleteConversation = async (partnerId, e) => {
        e?.stopPropagation();
        const ok = await confirm({ title: 'Delete this conversation?', message: 'The messages are removed for you. This cannot be undone.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        
        try {
            await messagingApi.deleteConversation(partnerId, hotelId);
            // Remove from local state
            setConversations(prev => prev.filter(c => c.partner?._id !== partnerId));
            setActiveConvMenu(null);
            // Close chat if it's the active one
            if (activeChat?.contact?._id === partnerId) {
                setActiveChat(null);
            }
        } catch (err) {
            console.error('Failed to delete conversation:', err);
            toast.error('The conversation could not be deleted. Please try again.');
        }
    };

    const handleArchiveConversation = async (partnerId, e) => {
        e?.stopPropagation();
        try {
            await messagingApi.archiveConversation(partnerId, hotelId);
            // Remove from local state
            setConversations(prev => prev.filter(c => c.partner?._id !== partnerId));
            setActiveConvMenu(null);
            // Close chat if it's the active one
            if (activeChat?.contact?._id === partnerId) {
                setActiveChat(null);
            }
        } catch (err) {
            console.error('Failed to archive conversation:', err);
            toast.error('The conversation could not be archived. Please try again.');
        }
    };

    const handleMuteConversation = async (partnerId, e) => {
        e?.stopPropagation();
        try {
            const isMuted = mutedConversations.has(partnerId);
            if (isMuted) {
                await messagingApi.unmuteConversation(partnerId, hotelId);
                setMutedConversations(prev => {
                    const next = new Set(prev);
                    next.delete(partnerId);
                    return next;
                });
            } else {
                await messagingApi.muteConversation(partnerId, hotelId);
                setMutedConversations(prev => new Set(prev).add(partnerId));
            }
            setActiveConvMenu(null);
        } catch (err) {
            console.error('Failed to mute/unmute conversation:', err);
            toast.error('Mute could not be changed. Please try again.');
        }
    };

    const handleMarkUnread = async (partnerId, e) => {
        e?.stopPropagation();
        try {
            await messagingApi.markConversationUnread(partnerId, hotelId);
            // Update local state to show as unread
            setConversations(prev => prev.map(c =>
                c.partner?._id === partnerId ? { ...c, unreadCount: 1 } : c
            ));
            setActiveConvMenu(null);
        } catch (err) {
            console.error('Failed to mark as unread:', err);
            toast.error('Could not mark it as unread. Please try again.');
        }
    };

    // Close menu when clicking outside
    useEffect(() => {
        const handleClickOutside = (e) => {
            if (activeConvMenu && !e.target.closest('.msg-conv-menu-wrapper')) {
                setActiveConvMenu(null);
            }
        };
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, [activeConvMenu]);

    const formatRoleLabel = useCallback((role) => {
        const r = (role || '').toLowerCase();
        if (r === 'chief' || r === 'kitchen' || r === 'chef') return 'Kitchen Staff';
        if (r === 'waiter') return 'Waiter';
        if (r === 'receptionist') return 'Receptionist';
        if (r === 'manager') return 'Manager';
        if (r === 'owner') return 'Owner';
        if (r === 'admin' || r === 'hoteladmin') return 'Hotel Admin';
        if (r === 'guest') return 'Guest';
        if (!r || r === 'other' || r === 'staff') return 'Staff';
        return r.charAt(0).toUpperCase() + r.slice(1);
    }, []);

    // All unique staff contacts across every role group
    const allContactsBase = useMemo(() => {
        const raw = [
            ...(contacts.receptionists || []),
            ...(contacts.waiters || []),
            ...(contacts.chefs || []),
            ...(contacts.managers || []),
            ...(contacts.other || []),
        ];
        const seen = new Set();
        return raw.filter(c => {
            const id = String(c?._id || '');
            if (!id || seen.has(id)) return false;
            seen.add(id);
            return true;
        });
    }, [contacts]);

    // Filtered contacts for the Contacts tab
    const allContacts = useMemo(() => {
        if (!searchQuery) return allContactsBase;
        const q = searchQuery.toLowerCase();

        return allContactsBase.filter(c =>
            c.fullname?.toLowerCase().includes(q) ||
            c.companyRole?.toLowerCase().includes(q) ||
            formatRoleLabel(c.companyRole).toLowerCase().includes(q) ||
            c.email?.toLowerCase().includes(q)
        );
    }, [allContactsBase, searchQuery, formatRoleLabel]);

    // Channel definitions (shown only in the Channels tab)
    const channels = useMemo(() => [
        { id: 'reception',    label: 'Guest · Front Desk', icon: '🛎️',  desc: 'Guest messages to the front desk' },
        { id: 'room-service', label: 'Guest · Room Service', icon: '🍽️', desc: 'Guest dining & room-service requests' },
        { id: 'waiter',       label: 'Waiters',    icon: '🍽️',  desc: 'Message all waiters' },
        { id: 'chef',         label: 'Kitchen',    icon: '👨‍🍳', desc: 'Message all kitchen staff' },
        { id: 'receptionist', label: 'Reception',  icon: '🏨',  desc: 'Message all receptionists' },
        { id: 'all',          label: 'Broadcast',  icon: '📢',  desc: 'Message all hotel staff' },
    ].filter((ch) => canUseMessagingChannel(staffRole, ch.id)), [staffRole]);

    // Specific users list for the Chats tab (direct user conversations + all specific staff users)
    const filteredConversations = useMemo(() => {
        // Keep only specific user conversations (never generic role channels)
        const directConvs = conversations.filter(
            c => !c.isChannel && (!c.channel || c.channel === 'direct') && c.partner?._id
        );

        const merged = [...directConvs];
        const seenPartnerIds = new Set(merged.map(c => String(c.partner?._id)));

        // Include every specific staff user so clicking any user opens their private message
        allContactsBase.forEach(contact => {
            const cid = String(contact._id);
            if (!seenPartnerIds.has(cid)) {
                seenPartnerIds.add(cid);
                merged.push({
                    isChannel: false,
                    channel: 'direct',
                    partner: {
                        _id: contact._id,
                        fullname: contact.fullname,
                        email: contact.email,
                        companyRole: contact.companyRole || contact.role || 'staff',
                        profilePicture: contact.profilePicture,
                    },
                    lastMessage: null,
                    unreadCount: 0,
                });
            }
        });

        // Sort: active conversations first (by latest message time), then online users, then alphabetical
        merged.sort((a, b) => {
            const timeA = a.lastMessage?.createdAt ? new Date(a.lastMessage.createdAt).getTime() : 0;
            const timeB = b.lastMessage?.createdAt ? new Date(b.lastMessage.createdAt).getTime() : 0;
            if (timeA !== timeB) return timeB - timeA;
            const onlineA = onlineUserIds.has(String(a.partner?._id)) ? 1 : 0;
            const onlineB = onlineUserIds.has(String(b.partner?._id)) ? 1 : 0;
            if (onlineA !== onlineB) return onlineB - onlineA;
            return (a.partner?.fullname || '').localeCompare(b.partner?.fullname || '');
        });

        if (!searchQuery) return merged;
        const q = searchQuery.toLowerCase();
        return merged.filter(c =>
            c.partner?.fullname?.toLowerCase().includes(q) ||
            c.partner?.companyRole?.toLowerCase().includes(q) ||
            formatRoleLabel(c.partner?.companyRole).toLowerCase().includes(q) ||
            c.partner?.email?.toLowerCase().includes(q)
        );
    }, [conversations, allContactsBase, onlineUserIds, searchQuery, formatRoleLabel]);

    // Check if a specific user is typing
    const isPartnerTyping = useCallback((partnerId) => {
        return typingUsers.some(u => u.userId === partnerId);
    }, [typingUsers]);

    // Handle key press in input
    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
        }
    };

    // ─── Render: Recent Chats List (Specific Users -> Private Message) ───
    const renderChatsList = () => {
        if (isLoadingConversations && isLoadingContacts && filteredConversations.length === 0) {
            return (
                <div className="msg-loading">
                    <Loader2 size={24} />
                </div>
            );
        }

        if (filteredConversations.length === 0) {
            return (
                <div className="msg-empty">
                    <div className="msg-empty-icon">
                        <MessageCircle size={28} />
                    </div>
                    <h4>{searchQuery ? 'No matching users' : 'No staff members found'}</h4>
                    <p>{searchQuery ? 'Try a different name or role.' : 'Other hotel staff will appear here for private messaging.'}</p>
                </div>
            );
        }

        return (
            <div className="msg-list">
                {filteredConversations.map(conv => {
                    const isSentByMe = conv.lastMessage?.senderId?.toString() === currentUserId;
                    const hasMessage = Boolean(conv.lastMessage);
                    const msgPreview = conv.lastMessage?.messageType === 'call_request'
                        ? '📞 Call'
                        : conv.lastMessage?.content || '';
                    const partnerId = conv.partner?._id;
                    const isMuted = mutedConversations.has(partnerId);
                    const isOnline = onlineUserIds.has(String(partnerId));
                    const roleLabel = formatRoleLabel(conv.partner?.companyRole);
                    const roomTag = conv.partner?.roomNumber ? ` · Room ${conv.partner.roomNumber}` : '';

                    return (
                        <div key={partnerId} className="msg-conv-item-wrapper">
                            <button
                                className={`msg-contact-item ${activeChat?.contact?._id === partnerId ? 'active' : ''}`}
                                onClick={() => openDirectChat(conv.partner)}
                            >
                                <div style={{ position: 'relative', flexShrink: 0 }}>
                                    <ContactAvatar contact={conv.partner} />
                                    {isOnline && (
                                        <span
                                            style={{
                                                position: 'absolute',
                                                bottom: 1,
                                                right: 1,
                                                width: 10,
                                                height: 10,
                                                borderRadius: '50%',
                                                background: '#22c55e',
                                                border: '2px solid #fff',
                                            }}
                                            title="Online"
                                        />
                                    )}
                                </div>
                                <div className="msg-contact-info">
                                    <span className="msg-contact-name">
                                        {isMuted && <BellOff size={12} style={{ marginRight: 4, opacity: 0.5, verticalAlign: 'middle' }} />}
                                        {conv.partner?.fullname || 'Unknown'}
                                        <span
                                            style={{
                                                marginLeft: 6,
                                                fontSize: 10,
                                                fontWeight: 600,
                                                padding: '1px 6px',
                                                borderRadius: 999,
                                                background: 'rgba(99, 102, 241, 0.12)',
                                                color: '#6366f1',
                                                verticalAlign: 'middle',
                                            }}
                                        >
                                            {roleLabel}{roomTag}
                                        </span>
                                    </span>
                                    <span className={`msg-conv-preview ${conv.unreadCount > 0 ? 'unread' : ''}`}>
                                        {hasMessage ? (
                                            <>
                                                {isSentByMe && (
                                                    conv.lastMessage?.isRead
                                                        ? <CheckCheck size={13} style={{ color: '#3b82f6', marginRight: 3, verticalAlign: 'middle', display: 'inline' }} />
                                                        : <Check size={13} style={{ opacity: 0.4, marginRight: 3, verticalAlign: 'middle', display: 'inline' }} />
                                                )}
                                                {isSentByMe ? 'You: ' : ''}{msgPreview.length > 30 ? msgPreview.slice(0, 30) + '...' : msgPreview}
                                            </>
                                        ) : (
                                            <span style={{ opacity: 0.65 }}>Tap to open private message</span>
                                        )}
                                    </span>
                                </div>
                                <div className="msg-contact-meta">
                                    {hasMessage ? (
                                        <span className="msg-contact-time">{formatTime(conv.lastMessage?.createdAt)}</span>
                                    ) : (
                                        <Phone
                                            size={14}
                                            style={{ color: '#6366f1', cursor: 'pointer', opacity: 0.8 }}
                                            onClick={(e) => { e.stopPropagation(); handleCall(conv.partner); }}
                                            title={`Call ${conv.partner?.fullname || 'user'}`}
                                        />
                                    )}
                                    {conv.unreadCount > 0 && (
                                        <span className="msg-contact-unread">{conv.unreadCount > 99 ? '99+' : conv.unreadCount}</span>
                                    )}
                                </div>
                            </button>
                            {hasMessage && (
                                <div className="msg-conv-menu-wrapper">
                                    <button
                                        className="msg-conv-menu-btn"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setActiveConvMenu(activeConvMenu === partnerId ? null : partnerId);
                                        }}
                                        aria-label="Conversation options"
                                    >
                                        <MoreVertical size={16} />
                                    </button>
                                    {activeConvMenu === partnerId && (
                                        <div className="msg-conv-menu">
                                            <button
                                                className="msg-conv-menu-item"
                                                onClick={(e) => handleMarkUnread(partnerId, e)}
                                            >
                                                <MailOpen size={16} />
                                                <span>Mark as Unread</span>
                                            </button>
                                            <button
                                                className="msg-conv-menu-item"
                                                onClick={(e) => handleMuteConversation(partnerId, e)}
                                            >
                                                {isMuted ? <Bell size={16} /> : <BellOff size={16} />}
                                                <span>{isMuted ? 'Unmute' : 'Mute'}</span>
                                            </button>
                                            <button
                                                className="msg-conv-menu-item"
                                                onClick={(e) => handleArchiveConversation(partnerId, e)}
                                            >
                                                <Archive size={16} />
                                                <span>Archive</span>
                                            </button>
                                            <button
                                                className="msg-conv-menu-item danger"
                                                onClick={(e) => handleDeleteConversation(partnerId, e)}
                                            >
                                                <Trash2 size={16} />
                                                <span>Delete</span>
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        );
    };

    // ─── Render: Contact List ───
    const renderContactList = () => {
        if (isLoadingContacts) {
            return (
                <div className="msg-loading">
                    <Loader2 size={24} />
                </div>
            );
        }

        if (allContacts.length === 0) {
            return (
                <div className="msg-empty">
                    <div className="msg-empty-icon">
                        <Users size={28} />
                    </div>
                    <h4>No contacts found</h4>
                    <p>There are no other staff members in your hotel to message.</p>
                </div>
            );
        }

        const groups = [
            { label: 'Receptionists', items: contacts.receptionists || [] },
            { label: 'Waiters', items: contacts.waiters || [] },
            { label: 'Kitchen Staff', items: contacts.chefs || [] },
            { label: 'Management', items: contacts.managers || [] },
            { label: 'Other Staff', items: contacts.other || [] },
        ].filter(g => g.items.length > 0);

        if (searchQuery) {
            return (
                <div className="msg-list">
                    {allContacts.map(contact => (
                        <button
                            key={contact._id}
                            className="msg-contact-item"
                            onClick={() => openDirectChat(contact)}
                        >
                            <ContactAvatar contact={contact} />
                            <div className="msg-contact-info">
                                <span className="msg-contact-name">{contact.fullname}</span>
                                <span className="msg-contact-role">{formatRoleLabel(contact.companyRole)}</span>
                            </div>
                        </button>
                    ))}
                </div>
            );
        }

        return (
            <div className="msg-list">
                {groups.map(group => (
                    <React.Fragment key={group.label}>
                        <div className="msg-group-label">{group.label}</div>
                        {group.items.map(contact => (
                            <button
                                key={contact._id}
                                className="msg-contact-item"
                                onClick={() => openDirectChat(contact)}
                            >
                                <ContactAvatar contact={contact} />
                                <div className="msg-contact-info">
                                    <span className="msg-contact-name">{contact.fullname}</span>
                                    <span className="msg-contact-role">
                                        {contact.email || formatRoleLabel(contact.companyRole)}
                                    </span>
                                </div>
                                <div className="msg-contact-meta">
                                    <Phone size={14} style={{ color: '#6366f1', cursor: 'pointer' }}
                                        onClick={(e) => { e.stopPropagation(); handleCall(contact); }}
                                    />
                                </div>
                            </button>
                        ))}
                    </React.Fragment>
                ))}
            </div>
        );
    };

    // ─── Render: Channel List ───
    const renderChannelList = () => (
        <div className="msg-list">
            <div className="msg-group-label">Team Channels</div>
            {channels.map(ch => (
                <button
                    key={ch.id}
                    className="msg-contact-item"
                    onClick={() => openChannelChat(ch.id)}
                >
                    <div
                        className="msg-contact-avatar"
                        style={{ background: '#6366f1', fontSize: 20 }}
                    >
                        {ch.icon}
                    </div>
                    <div className="msg-contact-info">
                        <span className="msg-contact-name">{ch.label}</span>
                        <span className="msg-contact-role">{ch.desc}</span>
                    </div>
                </button>
            ))}
        </div>
    );

    // ─── Render: Chat View ───
    const renderChatView = () => {
        const chatName = activeChat?.type === 'direct'
            ? activeChat.contact?.fullname || 'Unknown'
            : channels.find(c => c.id === activeChat?.channel)?.label || activeChat?.channel;

        // Check if the chat partner is currently typing
        const partnerTyping = activeChat?.type === 'direct'
            ? isPartnerTyping(activeChat.contact?._id)
            : false;

        // For channels: check channel-scoped typing
        const channelTypers = activeChat?.type === 'channel'
            ? (channelTypingUsers[activeChat.channel] || [])
            : [];

        return (
            <div className="msg-chat">
                {/* Chat Header */}
                <div className="msg-chat-header">
                    <button className="msg-chat-back" onClick={() => { setActiveChat(null); setMessages([]); setTypingUsers([]); loadConversations(); }}>
                        <ArrowLeft size={18} />
                    </button>

                    {activeChat?.type === 'direct' ? (
                        <ContactAvatar contact={activeChat.contact} size={36} />
                    ) : (
                        <div className="msg-contact-avatar" style={{ width: 36, height: 36, background: '#6366f1', fontSize: 18 }}>
                            {channels.find(c => c.id === activeChat?.channel)?.icon || '💬'}
                        </div>
                    )}

                    <div className="msg-chat-user-info">
                        <span className="msg-chat-user-name">{chatName}</span>
                        {(partnerTyping || channelTypers.length > 0) ? (
                            <span className="msg-chat-user-status" style={{ color: '#6366f1', fontWeight: 600 }}>
                                {channelTypers.length > 0
                                    ? `${channelTypers[0].fullname.split(' ')[0]} is typing...`
                                    : 'typing...'}
                            </span>
                        ) : activeChat?.type === 'direct' && onlineUserIds.has(String(activeChat.contact?._id)) ? (
                            <span className="msg-chat-user-status">
                                <span className="dot" />
                                Online
                            </span>
                        ) : activeChat?.type === 'direct' ? (
                            <span className="msg-chat-user-status offline">
                                <span className="dot" />
                                Offline
                            </span>
                        ) : isConnected ? (
                            <span className="msg-chat-user-status">
                                <span className="dot" />
                                Online
                            </span>
                        ) : (
                            <span className="msg-chat-user-status offline">
                                <span className="dot" />
                                Offline
                            </span>
                        )}
                    </div>

                    {activeChat?.type === 'direct' && canVoiceCall(activeChat.contact) && (
                        <div className="msg-chat-actions">
                            <button
                                className="msg-chat-action-btn"
                                onClick={() => handleCall(activeChat.contact)}
                                title="Voice Call"
                            >
                                <Phone size={18} />
                            </button>
                        </div>
                    )}
                </div>

                {/* Messages */}
                <div className="msg-messages">
                    {isLoadingMessages ? (
                        <div className="msg-loading">
                            <Loader2 size={24} />
                        </div>
                    ) : messages.length === 0 ? (
                        <div className="msg-empty">
                            <div className="msg-empty-icon">
                                <MessageCircle size={28} />
                            </div>
                            <h4>Start a conversation</h4>
                            <p>Send a message to begin chatting with {chatName}.</p>
                        </div>
                    ) : (
                        <>
                            {messages.map((msg, idx) => {
                                const isSent = msg.sender?._id === currentUserId;
                                const showDate = idx === 0 || (
                                    new Date(msg.createdAt).toDateString() !==
                                    new Date(messages[idx - 1]?.createdAt).toDateString()
                                );

                                return (
                                    <React.Fragment key={msg._id || idx}>
                                        {showDate && (
                                            <div className="msg-date-divider">
                                                <span>{new Date(msg.createdAt).toLocaleDateString('en-US', {
                                                    weekday: 'short', month: 'short', day: 'numeric'
                                                })}</span>
                                            </div>
                                        )}
                                        <MessageBubble
                                            message={msg}
                                            isSent={isSent}
                                            isChannel={activeChat?.type === 'channel'}
                                        />
                                    </React.Fragment>
                                );
                            })}
                        </>
                    )}

                    {/* Typing indicator in messages area */}
                    {(typingUsers.length > 0 || channelTypers.length > 0) && (
                        <div className="msg-typing">
                            <div className="msg-typing-dots">
                                <span /><span /><span />
                            </div>
                            {channelTypers.length > 0 && (
                                <span style={{ fontSize: 11, opacity: 0.7, marginLeft: 6 }}>
                                    {channelTypers[0].fullname.split(' ')[0]}
                                </span>
                            )}
                        </div>
                    )}

                    <div ref={messagesEndRef} />
                </div>

                {/* Input Area */}
                <div className="msg-input-area">
                    <button
                        className="msg-emoji-btn"
                        onClick={() => setShowEmojiPicker(prev => !prev)}
                        title="Emoji"
                        type="button"
                    >
                        <Smile size={20} />
                    </button>
                    <div className="msg-input-wrapper">
                        {showEmojiPicker && (
                            <EmojiPicker
                                onSelect={(emoji) => {
                                    setMessageInput(prev => prev + emoji);
                                    inputRef.current?.focus();
                                }}
                                onClose={() => setShowEmojiPicker(false)}
                            />
                        )}
                        <textarea
                            ref={inputRef}
                            className="msg-input"
                            placeholder="Type a message..."
                            value={messageInput}
                            onChange={(e) => { setMessageInput(e.target.value); handleTyping(); }}
                            onKeyDown={handleKeyDown}
                            rows={1}
                        />
                    </div>
                    <button
                        className="msg-send-btn"
                        onClick={sendMessage}
                        disabled={!messageInput.trim() || isSending}
                        title="Send"
                    >
                        <Send size={16} />
                    </button>
                </div>
            </div>
        );
    };

    return (
        <>
            {confirmDialog}
            {/* Floating Action Button */}
            {showFab && (
                <button className="msg-fab" onClick={onToggle} title="Messages">
                    {isOpen ? <X size={24} /> : <MessageCircle size={24} />}
                    {!isOpen && unreadCount > 0 && (
                        <span className="msg-fab-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
                    )}
                </button>
            )}

            {/* Panel */}
            <div ref={panelRef} className={`msg-panel ${isOpen ? 'open' : ''} ${isDark ? 'dark' : ''}`}>
                {activeChat ? (
                    renderChatView()
                ) : (
                    <>
                        {/* Header */}
                        <div className="msg-header">
                            <div className="msg-header-left">
                                <h3>Messages</h3>
                                <span className="msg-online-count">
                                    • {allContactsBase.length} {allContactsBase.length === 1 ? 'user' : 'users'}
                                </span>
                            </div>
                            <div className="msg-header-actions">
                                <button className="msg-header-btn" onClick={onToggle} title="Close">
                                    <X size={18} />
                                </button>
                            </div>
                        </div>

                        {/* Tabs */}
                        <div className="msg-tabs">
                            <button
                                className={`msg-tab ${activeTab === 'chats' ? 'active' : ''}`}
                                onClick={() => setActiveTab('chats')}
                            >
                                <Clock size={15} />
                                Chats
                                {unreadCount > 0 && (
                                    <span className="msg-tab-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
                                )}
                            </button>
                            <button
                                className={`msg-tab ${activeTab === 'contacts' ? 'active' : ''}`}
                                onClick={() => setActiveTab('contacts')}
                            >
                                <User size={15} />
                                Contacts
                            </button>
                            <button
                                className={`msg-tab ${activeTab === 'channels' ? 'active' : ''}`}
                                onClick={() => setActiveTab('channels')}
                            >
                                <Users size={15} />
                                Channels
                            </button>
                        </div>

                        {/* Search (Chats & Contacts) */}
                        {activeTab !== 'channels' && (
                            <div className="msg-search">
                                <div className="msg-search-input-wrapper">
                                    <Search size={15} className="msg-search-icon" />
                                    <input
                                        className="msg-search-input"
                                        placeholder="Search users by name or role..."
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                    />
                                </div>
                            </div>
                        )}

                        {/* Content */}
                        {activeTab === 'chats' && renderChatsList()}
                        {activeTab === 'contacts' && renderContactList()}
                        {activeTab === 'channels' && renderChannelList()}
                    </>
                )}
            </div>

            {/* Call Modal */}
            {activeCall && (
                <CallModal
                    call={activeCall}
                    onAnswer={handleAnswerCall}
                    onDecline={handleDeclineCall}
                    onEnd={handleEndCall}
                    onRetryMic={handleRetryMic}
                />
            )}
        </>
    );
};

export default MessagingPanel;
