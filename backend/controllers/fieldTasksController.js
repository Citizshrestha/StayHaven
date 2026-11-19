/**
 * Phone task screens for housekeeping and maintenance staff.
 *
 * Housekeeping: rooms waiting to be cleaned (mine first, then unclaimed),
 * start / done / give back, a note per room, guest requests for cleaning,
 * towels and toiletries, and what I finished today.
 *
 * Maintenance: jobs due now (mine first, then unclaimed), jobs coming up,
 * rooms out of service, guest "something needs fixing" requests, and what I
 * finished today. Start / pause / finish use the maintenance endpoints.
 *
 * Both can report a problem, which becomes a maintenance job.
 */
import mongoose from "mongoose";
import { HousekeepingTask } from "../models/housekeepingTask.schema.js";
import { MaintenanceSchedule } from "../models/maintenanceSchedule.schema.js";
import { GuestRequest } from "../models/guestRequest.schema.js";
import { Room } from "../models/room.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { User } from "../models/user.schema.js";
import { Role } from "../models/role.schema.js";
import { ActivityLog } from "../models/activityLog.schema.js";
import { emitToHotel } from "../config/socket.js";
import { getReceptionScope, scopeFilter, dayRange } from "./receptionScope.js";
import { notifyRequester } from "./receptionController.js";
import { createNotificationInternal } from "./notificationController.js";
import { refreshOverdue, ACTIVE_JOB, PRIORITIES } from "./maintenanceController.js";
import { syncRoomCards, boardCards, arrivingToday } from "../services/housekeepingBoard.js";

const isId = (id) => mongoose.isValidObjectId(id);
const sameId = (a, b) => Boolean(a) && Boolean(b) && String(a?._id || a) === String(b?._id || b);
const roleOf = (user) => user?.role?.name || user?.companyRole || "";
const SUPERVISORS = new Set(["manager", "hoteladmin", "owner", "admin", "superadmin"]);

const ctx = (req) => {
  const scope = getReceptionScope(req);
  return { ...scope, filter: scopeFilter(req) };
};

const fail = (res, err) => {
  const status = Number(err?.status) || 500;
  res.status(status).json({ success: false, message: err?.message || "Something went wrong" });
};

const logActivity = async (data) => {
  try {
    const log = await ActivityLog.create(data);
    if (data.hotel) emitToHotel(String(data.hotel), "activity-log", log);
  } catch { /* best-effort */ }
};

const safeEmit = (hotel, event, data) => {
  try { emitToHotel(String(hotel), event, data); } catch { /* best-effort */ }
};

// Hotel names, only needed when one person works at several hotels.
const hotelNames = async (scope) => {
  if (scope.hotelIds.length < 2) return new Map();
  const hotels = await Hotel.find({ _id: { $in: scope.hotelIds } }).select("name").lean();
  return new Map(hotels.map((h) => [String(h._id), h.name]));
};

const person = (id, name) => (id ? { _id: String(id), name: name || "Staff" } : null);
const roomOrder = (a, b) => String(a || "").localeCompare(String(b || ""), undefined, { numeric: true });

/* ─────────────────────────── Guest requests ─────────────────────────── */

// Which guest requests each team handles. Requests made in the guest portal
// before kinds were recorded fall back to their category.
const REQUEST_SCOPE = {
  housekeeping: { kinds: ["housekeeping", "amenities"], categories: ["Amenities"] },
  maintenance: { kinds: ["maintenance"], categories: ["Maintenance"] },
};
const teamOf = (req, wanted) => {
  const role = roleOf(req.user);
  if (REQUEST_SCOPE[role]) return role;
  return SUPERVISORS.has(role) ? wanted : null;
};
const requestMatchesTeam = (request, team) => {
  const scope = REQUEST_SCOPE[team];
  if (!scope) return false;
  return request.kind ? scope.kinds.includes(request.kind) : scope.categories.includes(request.category);
};
const teamRequestFilter = (team, userId) => {
  const scope = REQUEST_SCOPE[team];
  return {
    $or: [
      { status: "open", kind: { $in: scope.kinds } },
      { status: "open", kind: null, category: { $in: scope.categories } },
      { status: "assigned", assignedTo: userId },
    ],
  };
};

const URGENCY_RANK = { urgent: 0, medium: 1, low: 2 };
const requestShape = (r, userId, names) => ({
  _id: r._id,
  roomNumber: r.roomNumber,
  hotelName: names.get(String(r.hotel)) || undefined,
  kind: r.kind || null,
  category: r.category,
  description: r.description,
  urgency: r.urgency,
  status: r.status,
  mine: sameId(r.assignedTo, userId),
  guestName: r.guestName || null,
  createdAt: r.createdAt,
});

const loadRequests = async (filter, team, userId, names) => {
  const rows = await GuestRequest.find({ ...filter, ...teamRequestFilter(team, userId) })
    .sort({ createdAt: 1 }).limit(100).lean();
  return rows
    .map((r) => requestShape(r, userId, names))
    .sort((a, b) => (Number(b.mine) - Number(a.mine)) || (URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency]) || (new Date(a.createdAt) - new Date(b.createdAt)));
};

const findTeamRequest = async (req, id) => {
  if (!isId(id)) return null;
  return GuestRequest.findOne({ _id: id, ...scopeFilter(req) });
};

// POST /field/requests/:id/accept — "I'll do it"
export const acceptFieldRequest = async (req, res) => {
  try {
    const { userId, userName } = ctx(req);
    const request = await findTeamRequest(req, req.params.id);
    if (!request) return res.status(404).json({ success: false, message: "Request not found" });
    const team = teamOf(req, request.kind === "maintenance" || request.category === "Maintenance" ? "maintenance" : "housekeeping");
    if (request.status === "assigned" && sameId(request.assignedTo, userId)) return res.json({ success: true, data: request });
    if (request.status !== "open") {
      const who = request.status === "assigned" ? `${request.assignedToName || "Someone"} is already on it.` : "This request is already closed.";
      return res.status(409).json({ success: false, message: who });
    }
    if (!requestMatchesTeam(request, team)) return res.status(403).json({ success: false, message: "This request is for another team." });

    const updated = await GuestRequest.findOneAndUpdate(
      { _id: request._id, status: "open" },
      { $set: { status: "assigned", assignedTo: userId, assignedToName: userName } },
      { new: true },
    );
    if (!updated) return res.status(409).json({ success: false, message: "Someone else just took this request." });

    await logActivity({
      hotel: updated.hotel, company: updated.company, entityType: "request", entityId: updated.roomNumber, action: "assigned",
      description: `${userName || "Staff"} is handling a request for Room ${updated.roomNumber}`,
      icon: "Users", color: "#06b6d4", actor: userId, actorName: userName,
    });
    safeEmit(updated.hotel, "request-update", updated);
    notifyRequester(updated);
    res.json({ success: true, message: "It's yours", data: updated });
  } catch (err) {
    fail(res, err);
  }
};

// POST /field/requests/:id/done
export const completeFieldRequest = async (req, res) => {
  try {
    const { userId, userName } = ctx(req);
    const request = await findTeamRequest(req, req.params.id);
    if (!request) return res.status(404).json({ success: false, message: "Request not found" });
    if (!["open", "assigned"].includes(request.status)) return res.status(409).json({ success: false, message: "This request is already closed." });
    const team = teamOf(req, request.kind === "maintenance" || request.category === "Maintenance" ? "maintenance" : "housekeeping");
    const mine = request.status === "assigned" && sameId(request.assignedTo, userId);
    if (request.status === "assigned" && !mine && !SUPERVISORS.has(roleOf(req.user))) {
      return res.status(409).json({ success: false, message: `${request.assignedToName || "Someone else"} is handling this request.` });
    }
    if (request.status === "open" && !requestMatchesTeam(request, team)) return res.status(403).json({ success: false, message: "This request is for another team." });

    const updated = await GuestRequest.findOneAndUpdate(
      { _id: request._id, status: request.status },
      {
        $set: {
          status: "resolved", resolvedAt: new Date(), resolvedBy: userId, resolvedByName: userName,
          ...(request.status === "open" ? { assignedTo: userId, assignedToName: userName } : {}),
        },
      },
      { new: true },
    );
    if (!updated) return res.status(409).json({ success: false, message: "This request just changed. Pull to refresh." });

    await logActivity({
      hotel: updated.hotel, company: updated.company, entityType: "request", entityId: updated.roomNumber, action: "resolved",
      description: `${userName || "Staff"} finished a request for Room ${updated.roomNumber}`,
      icon: "CheckCircle", color: "#10b981", actor: userId, actorName: userName,
    });
    safeEmit(updated.hotel, "request-update", updated);
    notifyRequester(updated);
    res.json({ success: true, message: "Marked done. The guest is told.", data: updated });
  } catch (err) {
    fail(res, err);
  }
};

/* ─────────────────────────── Housekeeping ─────────────────────────── */

const CLEANABLE = ["needs-cleaning", "in-progress"];
const PRIORITY_RANK = { high: 0, medium: 1, normal: 2 };

const cardShape = (card, userId, arriving, names) => ({
  _id: card._id,
  roomId: card.room ? String(card.room) : null,
  roomNumber: card.roomNumber,
  roomType: card.roomType || null,
  floor: card.floor ?? null,
  hotelName: names.get(String(card.hotel)) || undefined,
  status: card.status,
  priority: card.priority || "normal",
  reason: card.reason || null,
  isOccupied: Boolean(card.isOccupied),
  checkoutToday: Boolean(card.checkoutToday),
  arrivingToday: arriving.has(String(card.room)),
  notes: card.notes || "",
  estimatedTime: card.estimatedTime || null,
  dirtySince: card.dirtySince || null,
  startedAt: card.startedAt || null,
  completedAt: card.completedAt || null,
  assignedTo: person(card.assignedTo, card.assignedToName),
  mine: sameId(card.assignedTo, userId),
});

const cardOrder = (a, b) =>
  (Number(b.status === "in-progress") - Number(a.status === "in-progress"))
  || (Number(b.arrivingToday) - Number(a.arrivingToday))
  || ((PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2))
  || (Number(a.isOccupied) - Number(b.isOccupied)) // empty rooms can be cleaned right away
  || roomOrder(a.roomNumber, b.roomNumber);

// GET /field/housekeeping
export const getHousekeepingWork = async (req, res) => {
  try {
    const scope = ctx(req);
    const { filter, userId, timezone } = scope;
    const { start, end } = dayRange(timezone);
    await syncRoomCards({ filter, timezone });

    const [cards, arriving, names, done] = await Promise.all([
      boardCards(filter),
      arrivingToday(filter, timezone),
      hotelNames(scope),
      HousekeepingTask.find({ ...filter, completedBy: userId, completedAt: { $gte: start, $lte: end } }).sort({ completedAt: -1 }).limit(100).lean(),
    ]);
    const team = teamOf(req, "housekeeping");
    const requestList = team ? await loadRequests(filter, team, userId, names) : [];

    const open = cards.filter((c) => CLEANABLE.includes(c.status)).map((c) => cardShape(c, userId, arriving, names));
    const mine = open.filter((c) => c.mine).sort(cardOrder);
    const available = open.filter((c) => !c.assignedTo).sort(cardOrder);
    const others = open.filter((c) => c.assignedTo && !c.mine).sort(cardOrder);
    const resolvedToday = await GuestRequest.countDocuments({ ...filter, resolvedBy: userId, resolvedAt: { $gte: start, $lte: end } });

    res.json({
      success: true,
      data: {
        mine,
        available,
        others,
        requests: requestList,
        done: done.map((c) => ({ _id: c._id, roomNumber: c.roomNumber, roomType: c.roomType, completedAt: c.completedAt, startedAt: c.startedAt, hotelName: names.get(String(c.hotel)) })),
        outOfService: cards.filter((c) => c.status === "maintenance").map((c) => ({ _id: c._id, roomNumber: c.roomNumber, hotelName: names.get(String(c.hotel)) })).sort((a, b) => roomOrder(a.roomNumber, b.roomNumber)),
        stats: {
          mine: mine.length,
          available: available.length,
          others: others.length,
          requests: requestList.length,
          cleanedToday: done.length,
          requestsDoneToday: resolvedToday,
        },
      },
    });
  } catch (err) {
    fail(res, err);
  }
};

const findCard = async (req, id) => {
  if (!isId(id)) return null;
  return HousekeepingTask.findOne({ _id: id, ...scopeFilter(req) }).lean();
};

// A card can be worked on while it waits for cleaning, by its cleaner or by
// anyone when nobody has it. Older cards (the room was cleaned since) are
// refused, so a stale phone screen can't reopen a finished room.
const checkCard = async (req, card) => {
  const { userId } = ctx(req);
  if (!card) return { status: 404, message: "Room not found" };
  if (!CLEANABLE.includes(card.status)) {
    return { status: 409, message: card.status === "maintenance" ? `Room ${card.roomNumber} is out of service for repairs.` : `Room ${card.roomNumber} is already clean.` };
  }
  const newest = await HousekeepingTask.findOne({ room: card.room }).sort({ createdAt: -1, _id: -1 }).select("_id").lean();
  if (newest && !sameId(newest._id, card._id)) return { status: 409, message: `Room ${card.roomNumber} changed. Pull to refresh.` };
  if (card.assignedTo && !sameId(card.assignedTo, userId) && !SUPERVISORS.has(roleOf(req.user))) {
    return { status: 409, message: `${card.assignedToName || "Someone else"} is cleaning Room ${card.roomNumber}.` };
  }
  return null;
};

const claimFilter = (card, userId) => ({
  _id: card._id,
  status: { $in: CLEANABLE },
  $or: [{ assignedTo: null }, { assignedTo: userId }, ...(card.assignedTo ? [{ assignedTo: card.assignedTo }] : [])],
});

// POST /field/housekeeping/:id/start
export const startCleaning = async (req, res) => {
  try {
    const { userId, userName } = ctx(req);
    const card = await findCard(req, req.params.id);
    const problem = await checkCard(req, card);
    if (problem) return res.status(problem.status).json({ success: false, message: problem.message });
    if (card.status === "in-progress" && sameId(card.assignedTo, userId)) return res.json({ success: true, data: card });

    const updated = await HousekeepingTask.findOneAndUpdate(
      claimFilter(card, userId),
      { $set: { status: "in-progress", assignedTo: userId, assignedToName: userName, startedAt: new Date() } },
      { new: true },
    );
    if (!updated) return res.status(409).json({ success: false, message: "Someone else just took this room. Pull to refresh." });

    await logActivity({
      hotel: updated.hotel, company: updated.company, entityType: "housekeeping", entityId: updated.roomNumber, action: "started",
      description: `${userName || "Staff"} started cleaning Room ${updated.roomNumber}`,
      icon: "Sparkles", color: "#f59e0b", actor: userId, actorName: userName,
    });
    safeEmit(updated.hotel, "housekeeping-update", updated);
    res.json({ success: true, message: `Room ${updated.roomNumber} started`, data: updated });
  } catch (err) {
    fail(res, err);
  }
};

// POST /field/housekeeping/:id/done
export const finishCleaning = async (req, res) => {
  try {
    const { userId, userName } = ctx(req);
    const note = req.body?.note;
    if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 500)) {
      return res.status(400).json({ success: false, message: "The note can be up to 500 characters." });
    }
    const card = await findCard(req, req.params.id);
    const problem = await checkCard(req, card);
    if (problem) return res.status(problem.status).json({ success: false, message: problem.message });

    const now = new Date();
    // The room becomes bookable first, so a board refresh in between never
    // sees a clean card on a dirty room (which would start a new card).
    let freed = false;
    if (card.room) {
      const guestIn = await Booking.exists({ room: card.room, status: "Checked-In" });
      await Room.updateOne({ _id: card.room, hotel: card.hotel }, { lastCleaned: now });
      if (!guestIn) {
        const r = await Room.updateOne({ _id: card.room, hotel: card.hotel, status: "cleaning" }, { status: "available" });
        freed = r.modifiedCount > 0;
      }
    }

    const updated = await HousekeepingTask.findOneAndUpdate(
      claimFilter(card, userId),
      {
        $set: {
          status: "clean", completedAt: now, completedBy: userId, completedByName: userName,
          assignedTo: card.assignedTo || userId, assignedToName: card.assignedTo ? card.assignedToName : userName,
          startedAt: card.startedAt || now, lastCleaned: now,
          ...(typeof note === "string" && note.trim() ? { notes: note.trim() } : {}),
        },
      },
      { new: true },
    );
    if (!updated) {
      if (freed) await Room.updateOne({ _id: card.room, status: "available" }, { status: "cleaning" });
      return res.status(409).json({ success: false, message: "This room just changed. Pull to refresh." });
    }

    if (freed) safeEmit(updated.hotel, "room-update", { roomId: updated.room, status: "available" });
    await logActivity({
      hotel: updated.hotel, company: updated.company, entityType: "housekeeping", entityId: updated.roomNumber, action: "cleaned",
      description: `${userName || "Staff"} cleaned Room ${updated.roomNumber}`,
      icon: "Sparkles", color: "#10b981", actor: userId, actorName: userName,
    });
    safeEmit(updated.hotel, "housekeeping-update", updated);
    res.json({
      success: true,
      message: freed ? `Room ${updated.roomNumber} is clean and ready to sell` : `Room ${updated.roomNumber} is clean`,
      data: updated,
      roomReady: freed,
    });
  } catch (err) {
    fail(res, err);
  }
};

// POST /field/housekeeping/:id/release — give a room back
export const releaseCleaning = async (req, res) => {
  try {
    const { userId, userName } = ctx(req);
    const card = await findCard(req, req.params.id);
    const problem = await checkCard(req, card);
    if (problem) return res.status(problem.status).json({ success: false, message: problem.message });
    if (!card.assignedTo) return res.json({ success: true, data: card });

    const updated = await HousekeepingTask.findOneAndUpdate(
      { _id: card._id, status: { $in: CLEANABLE }, assignedTo: card.assignedTo },
      { $set: { status: "needs-cleaning", assignedTo: null, assignedToName: null, startedAt: null } },
      { new: true },
    );
    if (!updated) return res.status(409).json({ success: false, message: "This room just changed. Pull to refresh." });
    await logActivity({
      hotel: updated.hotel, company: updated.company, entityType: "housekeeping", entityId: updated.roomNumber, action: "released",
      description: `${userName || "Staff"} gave back Room ${updated.roomNumber}`,
      icon: "Sparkles", color: "#64748b", actor: userId, actorName: userName,
    });
    safeEmit(updated.hotel, "housekeeping-update", updated);
    res.json({ success: true, message: `Room ${updated.roomNumber} is back in the list`, data: updated });
  } catch (err) {
    fail(res, err);
  }
};

// PATCH /field/housekeeping/:id/note
export const noteCleaning = async (req, res) => {
  try {
    const note = req.body?.note;
    if (typeof note !== "string" || note.length > 500) return res.status(400).json({ success: false, message: "The note can be up to 500 characters." });
    const card = await findCard(req, req.params.id);
    const problem = await checkCard(req, card);
    if (problem) return res.status(problem.status).json({ success: false, message: problem.message });
    const updated = await HousekeepingTask.findOneAndUpdate({ _id: card._id }, { $set: { notes: note.trim() } }, { new: true });
    safeEmit(updated.hotel, "housekeeping-update", updated);
    res.json({ success: true, message: "Note saved", data: updated });
  } catch (err) {
    fail(res, err);
  }
};

/* ─────────────────────────── Maintenance ─────────────────────────── */

const JOB_PRIORITY_RANK = { critical: 0, high: 1, normal: 2, low: 3 };
const STATUS_RANK = { "in-progress": 0, paused: 1, overdue: 2, scheduled: 3 };

const jobShape = (j, userId, names, guestRooms) => ({
  _id: j._id,
  title: j.title,
  description: j.description || "",
  category: j.category,
  priority: j.priority,
  status: j.status,
  roomId: j.room ? String(j.room) : null,
  roomNumber: j.roomNumber || null,
  location: j.location || null,
  guestInRoom: j.room ? guestRooms.has(String(j.room)) : false,
  hotelName: names.get(String(j.hotel)) || undefined,
  scheduledDate: j.scheduledDate,
  scheduledTime: j.scheduledTime || null,
  startedAt: j.startedAt || null,
  pausedReason: j.pausedReason || null,
  recurring: Boolean(j.recurring),
  repeat: j.recurring ? j.recurrencePattern?.frequency || null : null,
  checklist: (j.checklist || []).map((c) => ({ item: c.item, completed: Boolean(c.completed) })),
  reportedBy: j.createdByName || null,
  assignedTo: person(j.assignedTo, j.assignedToName),
  mine: sameId(j.assignedTo, userId),
});

const jobOrder = (a, b) =>
  (Number(b.mine && b.status === "in-progress") - Number(a.mine && a.status === "in-progress"))
  || ((STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9))
  || ((JOB_PRIORITY_RANK[a.priority] ?? 9) - (JOB_PRIORITY_RANK[b.priority] ?? 9))
  || (new Date(a.scheduledDate) - new Date(b.scheduledDate));

// GET /field/maintenance
export const getMaintenanceWork = async (req, res) => {
  try {
    const scope = ctx(req);
    const { filter, userId, timezone } = scope;
    const { start, end } = dayRange(timezone);
    const horizon = new Date(end.getTime() + 14 * 86400000);
    await refreshOverdue(req);

    const team = teamOf(req, "maintenance");
    const [jobs, done, names, blocked, inHouse] = await Promise.all([
      MaintenanceSchedule.find({ ...filter, status: { $in: ACTIVE_JOB }, scheduledDate: { $lte: horizon } }).sort({ scheduledDate: 1 }).limit(300).lean(),
      MaintenanceSchedule.find({ ...filter, completedBy: userId, completedAt: { $gte: start, $lte: end } }).sort({ completedAt: -1 }).limit(100).lean(),
      hotelNames(scope),
      Room.find({ ...filter, status: "maintenance" }).select("roomNumber hotel").lean(),
      Booking.find({ ...filter, status: "Checked-In", room: { $ne: null } }).select("room").lean(),
    ]);
    const guestRooms = new Set(inHouse.map((b) => String(b.room)));
    const requestList = team ? await loadRequests(filter, team, userId, names) : [];

    const shaped = jobs.map((j) => jobShape(j, userId, names, guestRooms));
    const dueNow = (j) => j.status !== "scheduled" || new Date(j.scheduledDate) <= end;
    const due = shaped.filter(dueNow);
    const mine = due.filter((j) => j.mine).sort(jobOrder);
    const available = due.filter((j) => !j.assignedTo).sort(jobOrder);
    const others = due.filter((j) => j.assignedTo && !j.mine).sort(jobOrder);
    const upcoming = shaped.filter((j) => !dueNow(j)).sort((a, b) => new Date(a.scheduledDate) - new Date(b.scheduledDate));

    // Rooms out of service, and whether any open job covers them.
    const openRooms = new Set(jobs.filter((j) => j.room && ["in-progress", "paused", "overdue", "scheduled"].includes(j.status)).map((j) => String(j.room)));
    const outOfService = blocked
      .map((r) => ({ _id: r._id, roomNumber: r.roomNumber, hotelName: names.get(String(r.hotel)), hasJob: openRooms.has(String(r._id)) }))
      .sort((a, b) => roomOrder(a.roomNumber, b.roomNumber));

    res.json({
      success: true,
      data: {
        mine,
        available,
        others,
        upcoming,
        requests: requestList,
        outOfService,
        done: done.map((j) => ({ _id: j._id, title: j.title, roomNumber: j.roomNumber, location: j.location, completedAt: j.completedAt, hotelName: names.get(String(j.hotel)) })),
        stats: {
          mine: mine.length,
          available: available.length,
          others: others.length,
          overdue: due.filter((j) => j.status === "overdue").length,
          upcoming: upcoming.length,
          requests: requestList.length,
          outOfService: outOfService.length,
          doneToday: done.length,
          startOfToday: start,
        },
      },
    });
  } catch (err) {
    fail(res, err);
  }
};

// POST /field/rooms/:id/ready — a blocked room with no job left goes to cleaning
export const releaseBlockedRoom = async (req, res) => {
  try {
    const { userId, userName, timezone } = ctx(req);
    if (!isId(req.params.id)) return res.status(404).json({ success: false, message: "Room not found" });
    const room = await Room.findOne({ _id: req.params.id, ...scopeFilter(req) }).select("roomNumber status hotel company").lean();
    if (!room) return res.status(404).json({ success: false, message: "Room not found" });
    if (room.status !== "maintenance") return res.status(409).json({ success: false, message: `Room ${room.roomNumber} is not out of service.` });
    const open = await MaintenanceSchedule.findOne({ room: room._id, status: { $in: ["in-progress", "paused"] } }).select("title").lean();
    if (open) return res.status(409).json({ success: false, message: `Finish "${open.title}" first. The room comes back when the job is done.` });

    const changed = await Room.updateOne({ _id: room._id, status: "maintenance" }, { status: "cleaning" });
    if (!changed.modifiedCount) return res.status(409).json({ success: false, message: "This room just changed. Pull to refresh." });
    await syncRoomCards({ roomIds: [room._id], reason: "after-repair", timezone });
    safeEmit(room.hotel, "room-update", { roomId: room._id, status: "cleaning" });
    await logActivity({
      hotel: room.hotel, company: room.company, entityType: "room", entityId: room.roomNumber, action: "status-change",
      description: `${userName || "Staff"} put Room ${room.roomNumber} back in service (sent for cleaning)`,
      icon: "Wrench", color: "#10b981", actor: userId, actorName: userName,
    });
    res.json({ success: true, message: `Room ${room.roomNumber} is sent for cleaning` });
  } catch (err) {
    fail(res, err);
  }
};

/* ─────────────────────────── Report a problem ─────────────────────────── */

const findTeam = async (hotelId, roleName) => {
  const role = await Role.findOne({ name: roleName }).select("_id").lean();
  return User.find({
    assignedProperties: hotelId,
    isActive: { $ne: false },
    staffRemovedAt: null,
    $or: [{ companyRole: roleName }, ...(role ? [{ role: role._id }] : [])],
  }).select("_id").lean();
};

// POST /field/issues
export const reportIssue = async (req, res) => {
  try {
    const { hotel, company, userId, userName, timezone } = ctx(req);
    const body = req.body || {};
    if (!hotel) return res.status(400).json({ success: false, message: "Choose a hotel first." });

    const title = String(body.title || "").trim();
    if (title.length < 3 || title.length > 120) return res.status(400).json({ success: false, message: "Say what is wrong (3-120 characters)." });
    const details = body.details == null ? "" : String(body.details).trim();
    if (details.length > 1000) return res.status(400).json({ success: false, message: "Details can be up to 1000 characters." });
    const priority = body.priority || "normal";
    if (!PRIORITIES.includes(priority)) return res.status(400).json({ success: false, message: "Choose how urgent it is." });
    const location = body.location == null ? "" : String(body.location).trim();
    if (location.length > 100) return res.status(400).json({ success: false, message: "Location can be up to 100 characters." });

    let room = null;
    if (body.roomId) {
      room = isId(body.roomId) ? await Room.findOne({ _id: body.roomId, hotel }).select("roomNumber status").lean() : null;
      if (!room) return res.status(404).json({ success: false, message: "Room not found" });
    }
    if (!room && location.length < 2) return res.status(400).json({ success: false, message: "Choose a room or say where it is." });

    // The same problem reported twice in a day is one job.
    const titleRx = new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
    const duplicate = await MaintenanceSchedule.findOne({
      hotel, status: { $in: ACTIVE_JOB }, title: titleRx, createdAt: { $gte: new Date(Date.now() - 86400000) },
      ...(room ? { room: room._id } : { location: new RegExp(`^${location.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }),
    }).select("_id").lean();
    if (duplicate) return res.status(409).json({ success: false, message: `This is already reported${room ? ` for Room ${room.roomNumber}` : ""}.` });

    const job = await MaintenanceSchedule.create({
      hotel, company, room: room?._id, roomNumber: room?.roomNumber, location: room ? undefined : location,
      title, description: details || undefined, category: "repair", scheduleType: "one-time",
      scheduledDate: new Date(), priority, assignedDepartment: "maintenance",
      createdBy: userId, createdByName: userName,
    });

    // Out of service now, if asked and nobody is staying in the room.
    let blocked = false;
    let guestIn = false;
    if (room && body.blockRoom === true) {
      guestIn = Boolean(await Booking.exists({ room: room._id, status: "Checked-In" }));
      if (!guestIn) {
        const r = await Room.updateOne({ _id: room._id, hotel, status: { $in: ["available", "cleaning"] } }, { status: "maintenance" });
        blocked = r.modifiedCount > 0;
        if (blocked) {
          await syncRoomCards({ roomIds: [room._id], timezone });
          safeEmit(hotel, "room-update", { roomId: room._id, status: "maintenance" });
        }
      }
    }

    const where = room ? `Room ${room.roomNumber}` : location;
    await logActivity({
      hotel, company, entityType: "maintenance", entityId: String(job._id), action: "issue-reported",
      description: `${userName || "Staff"} reported: <strong>${title.replace(/[<>&"]/g, "")}</strong> (${where.replace(/[<>&"]/g, "")})`,
      icon: "Wrench", color: "#ef4444", actor: userId, actorName: userName,
    });
    safeEmit(hotel, "maintenance-update", { type: "created", schedule: job });

    const team = await findTeam(hotel, "maintenance");
    await Promise.all(team.filter((u) => !sameId(u._id, userId)).map((u) => createNotificationInternal({
      userId: u._id, senderId: userId, type: "task_assigned",
      title: `New problem: ${title}`.slice(0, 100),
      message: `${where}${priority === "critical" || priority === "high" ? " · Urgent" : ""}${details ? ` · ${details}` : ""}`.slice(0, 500),
      priority: priority === "critical" || priority === "high" ? "high" : "medium",
      actionUrl: "/maintenance-dashboard",
      payload: { scheduleId: String(job._id) },
    })));

    const note = room && body.blockRoom === true && guestIn ? " A guest is staying in the room, so it stays in use." : blocked ? ` Room ${room.roomNumber} is out of service until it is fixed.` : "";
    res.status(201).json({
      success: true,
      message: `Reported. ${team.length ? "Maintenance is told." : "No maintenance staff is set up for this hotel yet; the manager can see it."}${note}`,
      data: job,
      roomBlocked: blocked,
    });
  } catch (err) {
    fail(res, err);
  }
};

// GET /field/rooms — rooms to pick from when reporting a problem
export const listFieldRooms = async (req, res) => {
  try {
    const { hotel } = ctx(req);
    if (!hotel) return res.json({ success: true, data: [] });
    const rooms = await Room.find({ hotel }).select("roomNumber floor status").lean();
    rooms.sort((a, b) => roomOrder(a.roomNumber, b.roomNumber));
    res.json({ success: true, data: rooms.map((r) => ({ _id: r._id, roomNumber: r.roomNumber, floor: r.floor ?? null, status: r.status })) });
  } catch (err) {
    fail(res, err);
  }
};
