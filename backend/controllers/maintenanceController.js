import mongoose from "mongoose";
import { MaintenanceSchedule } from "../models/maintenanceSchedule.schema.js";
import { Room } from "../models/room.schema.js";
import { Booking } from "../models/booking.schema.js";
import { User } from "../models/user.schema.js";
import { getReceptionScope, scopeFilter, inScope, searchRegex, clampInt, dayRange } from "./receptionScope.js";
import { ActivityLog } from "../models/activityLog.schema.js";
import { emitToHotel } from "../config/socket.js";
import { createNotificationInternal } from "./notificationController.js";
import { syncRoomCardsSoon } from "../services/housekeepingBoard.js";

/**
 * Maintenance jobs: one-off repairs and repeating upkeep (generator service,
 * fire extinguisher checks). Managers plan and assign them; maintenance staff
 * start, pause and finish them from their phone screen.
 */

export const CATEGORIES = ["preventive", "repair", "inspection", "deep-cleaning", "renovation", "electrical", "plumbing", "hvac", "other"];
export const PRIORITIES = ["low", "normal", "high", "critical"];
export const ACTIVE_JOB = ["scheduled", "overdue", "in-progress", "paused"];
const REPEATS = { none: null, daily: "daily", weekly: "weekly", monthly: "monthly" };
const SUPERVISORS = new Set(["manager", "hoteladmin", "owner", "admin", "superadmin"]);

const isId = (id) => mongoose.isValidObjectId(id);
const roleOf = (user) => user?.role?.name || user?.companyRole || "";
const isSupervisor = (req) => SUPERVISORS.has(roleOf(req.user));
const sameId = (a, b) => Boolean(a) && Boolean(b) && String(a?._id || a) === String(b?._id || b);

const getCtx = (req) => {
  const scope = getReceptionScope(req);
  return { hotel: scope.hotel, company: scope.company, timezone: scope.timezone, userId: scope.userId, userName: scope.userName };
};

// Errors with a status (scope, validation) keep it; anything else is a 500.
const fail = (res, err) => {
  const status = Number(err?.status) || 500;
  res.status(status).json({ success: false, message: status === 500 ? (err?.message || "Something went wrong") : err.message });
};
const httpError = (status, message) => Object.assign(new Error(message), { status });

const logActivity = async (data) => {
  try {
    const log = await ActivityLog.create(data);
    if (data.hotel) emitToHotel(data.hotel.toString(), "activity-log", log);
    return log;
  } catch {
    /* activity logging is best-effort */
  }
};

const emitJob = (schedule, type) => {
  try {
    emitToHotel(String(schedule.hotel), "maintenance-update", { type, schedule });
  } catch { /* best-effort */ }
};

/** Mark overdue every unstarted job whose day has passed (hotel time). */
export const refreshOverdue = (req) => {
  const { timezone } = getCtx(req);
  return MaintenanceSchedule.updateOverdueTasks(scopeFilter(req), dayRange(timezone).start);
};

const findScopedJob = async (req, id) => {
  if (!isId(id)) return null;
  return MaintenanceSchedule.findOne({ _id: id, ...scopeFilter(req) });
};

// The assignee must be active staff of the job's hotel and company.
const resolveAssignee = async (req, hotelId, assignedTo) => {
  if (assignedTo === null || assignedTo === "") return { _id: null, fullname: null };
  if (!isId(assignedTo)) throw httpError(400, "Choose a staff member of this hotel.");
  const user = await User.findOne({
    _id: assignedTo, company: getCtx(req).company, assignedProperties: hotelId,
    staffRemovedAt: null, isActive: { $ne: false },
  }).select("fullname").lean();
  if (!user) throw httpError(400, "Choose a staff member of this hotel.");
  return user;
};

const notifyAssignee = async (schedule, assigneeId, actorId) => {
  if (!assigneeId || sameId(assigneeId, actorId)) return;
  const where = schedule.roomNumber ? `Room ${schedule.roomNumber}` : schedule.location || "the hotel";
  await createNotificationInternal({
    userId: assigneeId,
    senderId: actorId,
    type: "task_assigned",
    title: `New job: ${schedule.title}`.slice(0, 100),
    message: `${where} · ${schedule.priority === "critical" || schedule.priority === "high" ? "High priority · " : ""}${new Date(schedule.scheduledDate).toDateString()}`.slice(0, 500),
    priority: schedule.priority === "critical" || schedule.priority === "high" ? "high" : "medium",
    actionUrl: "/maintenance-dashboard",
    payload: { scheduleId: String(schedule._id) },
  }).catch(() => {});
};

const roomHasGuest = (roomId) => Booking.exists({ room: roomId, status: "Checked-In" });

// Take a room out of service while it is being repaired, unless a guest is in
// it (a dripping tap does not move the guest) or it is booked for arrival.
const blockRoom = async (schedule) => {
  if (!schedule.room) return false;
  if (await roomHasGuest(schedule.room)) return false;
  const res = await Room.updateOne({ _id: schedule.room, hotel: schedule.hotel, status: { $in: ["available", "cleaning"] } }, { status: "maintenance" });
  if (res.modifiedCount) {
    emitToHotel(String(schedule.hotel), "room-update", { roomId: schedule.room, status: "maintenance" });
    syncRoomCardsSoon({ roomIds: [schedule.room] });
    return true;
  }
  return false;
};

// When the last open job on a room ends, the room goes to cleaning (repairs
// leave dust) unless a guest is in it.
const releaseRoom = async (schedule, session) => {
  if (!schedule.room) return false;
  const stillOpen = await MaintenanceSchedule.exists({
    _id: { $ne: schedule._id }, room: schedule.room, status: { $in: ["in-progress", "paused"] },
  }).session(session || null);
  if (stillOpen) return false;
  const res = await Room.updateOne({ _id: schedule.room, hotel: schedule.hotel, status: "maintenance" }, { status: "cleaning" }, session ? { session } : {});
  return res.modifiedCount > 0;
};

const parseChecklist = (checklist) => {
  if (checklist === undefined) return undefined;
  if (!Array.isArray(checklist) || checklist.length > 50) throw httpError(400, "The checklist can have up to 50 items.");
  return checklist.map((c) => {
    const item = String(c?.item || "").trim();
    if (!item || item.length > 200) throw httpError(400, "Each checklist item needs text of up to 200 characters.");
    return { item, completed: Boolean(c.completed), completedAt: c.completed ? (c.completedAt || new Date()) : undefined };
  });
};

const textOrUndefined = (value, max, label) => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.trim().length > max) throw httpError(400, `${label} must be text of at most ${max} characters.`);
  return value.trim();
};

/**
 * Create a maintenance job
 */
export const createMaintenanceSchedule = async (req, res) => {
  try {
    const { hotel, company, userId, userName } = getCtx(req);
    const body = req.body || {};
    if (!hotel) return res.status(400).json({ success: false, message: "Choose a hotel first." });

    const title = String(body.title || "").trim();
    if (title.length < 2 || title.length > 200) return res.status(400).json({ success: false, message: "Title must be 2-200 characters." });
    const scheduledDate = new Date(body.scheduledDate);
    if (Number.isNaN(scheduledDate.getTime())) return res.status(400).json({ success: false, message: "Choose a valid date." });
    const category = body.category || "preventive";
    if (!CATEGORIES.includes(category)) return res.status(400).json({ success: false, message: "Choose a valid category." });
    const priority = body.priority || "normal";
    if (!PRIORITIES.includes(priority)) return res.status(400).json({ success: false, message: "Choose a valid priority." });
    const description = textOrUndefined(body.description, 1000, "Details");
    const location = textOrUndefined(body.location, 100, "Location");
    const checklist = parseChecklist(body.checklist) || [];

    let room = null;
    if (body.roomId) {
      room = isId(body.roomId) ? await Room.findOne({ _id: body.roomId, hotel }).select("roomNumber").lean() : null;
      if (!room) return res.status(404).json({ success: false, message: "Room not found" });
    }

    // Repeat: the simple choice from the form, or an explicit pattern.
    let recurring = false;
    let recurrencePattern;
    let scheduleType = body.scheduleType || "one-time";
    if (body.repeat !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(REPEATS, body.repeat)) return res.status(400).json({ success: false, message: "Choose how often it repeats." });
      if (REPEATS[body.repeat]) {
        recurring = true;
        recurrencePattern = { frequency: REPEATS[body.repeat], interval: 1 };
        scheduleType = REPEATS[body.repeat];
      } else scheduleType = "one-time";
    } else if (body.recurring && body.recurrencePattern?.frequency) {
      recurring = true;
      recurrencePattern = body.recurrencePattern;
    }

    let assignee = null;
    if (body.assignedTo) assignee = await resolveAssignee(req, hotel, body.assignedTo);

    const schedule = await MaintenanceSchedule.create({
      hotel, company, room: room?._id, roomNumber: room?.roomNumber, location,
      title, description, category, scheduleType, scheduledDate,
      scheduledTime: typeof body.scheduledTime === "string" && /^\d{2}:\d{2}$/.test(body.scheduledTime) ? body.scheduledTime : undefined,
      duration: clampInt(body.duration, 60, 5, 1440),
      recurring, recurrencePattern,
      assignedTo: assignee?._id || undefined, assignedToName: assignee?.fullname || undefined,
      assignedDepartment: ["housekeeping", "maintenance", "engineering", "external"].includes(body.assignedDepartment) ? body.assignedDepartment : "maintenance",
      priority, checklist,
      estimatedCost: Math.max(0, Number(body.estimatedCost) || 0),
      externalVendor: body.externalVendor,
      createdBy: userId, createdByName: userName,
    });
    await refreshOverdue(req);

    await logActivity({
      hotel, company, entityType: "maintenance", entityId: String(schedule._id), action: "schedule-created",
      description: `Maintenance planned: <strong>${title}</strong>${room ? ` for Room ${room.roomNumber}` : location ? ` (${location})` : ""}`,
      icon: "Wrench", color: "#f59e0b", actor: userId, actorName: userName,
    });
    emitJob(schedule, "created");
    await notifyAssignee(schedule, assignee?._id, userId);

    res.status(201).json({ success: true, message: "Job added", data: schedule });
  } catch (err) {
    fail(res, err);
  }
};

/**
 * List maintenance jobs with filters
 */
export const getMaintenanceSchedules = async (req, res) => {
  try {
    const { userId } = getCtx(req);
    const { status, category, priority, roomId, assignedTo, startDate, endDate, search } = req.query;
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 50, 1, 200);

    // Overdue first, so the list and the counts agree.
    await refreshOverdue(req);

    const filter = scopeFilter(req);
    if (status === "active") filter.status = { $in: ACTIVE_JOB };
    else if (status && status !== "all") filter.status = { $in: String(status).split(",").filter((s) => [...ACTIVE_JOB, "completed", "cancelled"].includes(s)) };
    if (category && category !== "all" && CATEGORIES.includes(category)) filter.category = category;
    if (priority && priority !== "all" && PRIORITIES.includes(priority)) filter.priority = priority;
    if (roomId && roomId !== "all") {
      if (!isId(roomId)) return res.status(400).json({ success: false, message: "Invalid room" });
      filter.room = roomId;
    }
    if (assignedTo === "me") filter.assignedTo = userId;
    else if (assignedTo === "none") filter.assignedTo = null;
    else if (assignedTo && assignedTo !== "all") {
      if (!isId(assignedTo)) return res.status(400).json({ success: false, message: "Invalid staff member" });
      filter.assignedTo = assignedTo;
    }
    if (startDate || endDate) {
      filter.scheduledDate = {};
      if (startDate && !Number.isNaN(new Date(startDate).getTime())) filter.scheduledDate.$gte = new Date(startDate);
      if (endDate && !Number.isNaN(new Date(endDate).getTime())) filter.scheduledDate.$lte = new Date(endDate);
    }
    const rx = searchRegex(search);
    if (rx) filter.$or = [{ title: rx }, { description: rx }, { roomNumber: rx }, { location: rx }, { assignedToName: rx }];

    // Active work first (most urgent on top), then the rest by date.
    const sort = filter.status?.$in?.every?.((s) => ACTIVE_JOB.includes(s))
      ? { scheduledDate: 1, _id: 1 }
      : { scheduledDate: -1, _id: -1 };

    const [schedules, total, stats] = await Promise.all([
      MaintenanceSchedule.find(filter)
        .populate("room", "roomNumber type floor status")
        .populate("assignedTo", "fullname profilePicture")
        .populate("completedBy", "fullname")
        .sort(sort)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      MaintenanceSchedule.countDocuments(filter),
      getMaintenanceStats(req),
    ]);

    res.json({
      success: true,
      data: schedules,
      stats,
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    fail(res, err);
  }
};

async function getMaintenanceStats(req) {
  const filter = scopeFilter(req);
  const { timezone } = getCtx(req);
  const { start, end } = dayRange(timezone);
  const weekEnd = new Date(end.getTime() + 7 * 86400000);
  const monthAgo = new Date(Date.now() - 30 * 86400000);

  const [byStatus, today, upcoming, spend] = await Promise.all([
    MaintenanceSchedule.aggregate([{ $match: filter }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    MaintenanceSchedule.countDocuments({ ...filter, scheduledDate: { $gte: start, $lte: end }, status: { $in: ACTIVE_JOB } }),
    MaintenanceSchedule.countDocuments({ ...filter, scheduledDate: { $gt: end, $lte: weekEnd }, status: { $in: ACTIVE_JOB } }),
    MaintenanceSchedule.aggregate([
      { $match: { ...filter, status: "completed", completedAt: { $gte: monthAgo } } },
      { $group: { _id: null, cost: { $sum: "$actualCost" }, n: { $sum: 1 } } },
    ]),
  ]);
  const count = Object.fromEntries(byStatus.map((s) => [s._id, s.n]));
  const total = byStatus.reduce((sum, s) => sum + s.n, 0);
  return {
    total,
    scheduled: count.scheduled || 0,
    inProgress: count["in-progress"] || 0,
    paused: count.paused || 0,
    completed: count.completed || 0,
    overdue: count.overdue || 0,
    cancelled: count.cancelled || 0,
    open: ACTIVE_JOB.reduce((sum, s) => sum + (count[s] || 0), 0),
    today,
    upcoming,
    completedLast30Days: spend[0]?.n || 0,
    costLast30Days: spend[0]?.cost || 0,
  };
}

/**
 * One job
 */
export const getMaintenanceScheduleById = async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ success: false, message: "Job not found" });
    const schedule = await MaintenanceSchedule.findOne({ _id: req.params.id, ...scopeFilter(req) })
      .populate("room", "roomNumber type floor status")
      .populate("assignedTo", "fullname email phone profilePicture")
      .populate("completedBy", "fullname")
      .populate("createdBy", "fullname")
      .lean();
    if (!schedule) return res.status(404).json({ success: false, message: "Job not found" });
    res.json({ success: true, data: schedule });
  } catch (err) {
    fail(res, err);
  }
};

const SUPERVISOR_FIELDS = ["title", "description", "category", "scheduledDate", "scheduledTime", "duration", "assignedTo", "priority", "checklist", "estimatedCost", "location", "repeat"];
// Maintenance staff may tick off the checklist; planning stays with managers.
const STAFF_FIELDS = ["checklist"];

/**
 * Edit a job
 */
export const updateMaintenanceSchedule = async (req, res) => {
  try {
    const { userId, userName, timezone } = getCtx(req);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const schedule = await findScopedJob(req, req.params.id);
    if (!schedule) return res.status(404).json({ success: false, message: "Job not found" });
    if (!ACTIVE_JOB.includes(schedule.status)) {
      return res.status(409).json({ success: false, message: `This job is ${schedule.status} and can't be changed.` });
    }

    const supervisor = isSupervisor(req);
    if (!supervisor && schedule.assignedTo && !sameId(schedule.assignedTo, userId)) {
      return res.status(403).json({ success: false, message: `${schedule.assignedToName || "Someone else"} has this job.` });
    }
    const allowed = supervisor ? SUPERVISOR_FIELDS : STAFF_FIELDS;
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    const refused = Object.keys(body).filter((k) => !allowed.includes(k) && k !== "hotelId");
    if (refused.length) return res.status(403).json({ success: false, message: `You can't change: ${refused.join(", ")}.` });

    let newAssignee;
    if (has("title")) {
      const title = String(body.title || "").trim();
      if (title.length < 2 || title.length > 200) return res.status(400).json({ success: false, message: "Title must be 2-200 characters." });
      schedule.title = title;
    }
    if (has("description")) schedule.description = textOrUndefined(body.description, 1000, "Details") || "";
    if (has("location")) schedule.location = textOrUndefined(body.location, 100, "Location") || undefined;
    if (has("category")) {
      if (!CATEGORIES.includes(body.category)) return res.status(400).json({ success: false, message: "Choose a valid category." });
      schedule.category = body.category;
    }
    if (has("priority")) {
      if (!PRIORITIES.includes(body.priority)) return res.status(400).json({ success: false, message: "Choose a valid priority." });
      schedule.priority = body.priority;
    }
    if (has("scheduledDate")) {
      const date = new Date(body.scheduledDate);
      if (Number.isNaN(date.getTime())) return res.status(400).json({ success: false, message: "Choose a valid date." });
      schedule.scheduledDate = date;
      // Moved to today or later: no longer overdue.
      if (schedule.status === "overdue" && date >= dayRange(timezone).start) schedule.status = "scheduled";
    }
    if (has("scheduledTime")) schedule.scheduledTime = /^\d{2}:\d{2}$/.test(String(body.scheduledTime || "")) ? body.scheduledTime : undefined;
    if (has("duration")) schedule.duration = clampInt(body.duration, 60, 5, 1440);
    if (has("estimatedCost")) schedule.estimatedCost = Math.max(0, Number(body.estimatedCost) || 0);
    if (has("checklist")) schedule.checklist = parseChecklist(body.checklist);
    if (has("repeat")) {
      if (!Object.prototype.hasOwnProperty.call(REPEATS, body.repeat)) return res.status(400).json({ success: false, message: "Choose how often it repeats." });
      schedule.recurring = Boolean(REPEATS[body.repeat]);
      schedule.recurrencePattern = REPEATS[body.repeat] ? { frequency: REPEATS[body.repeat], interval: 1 } : undefined;
      schedule.scheduleType = REPEATS[body.repeat] || "one-time";
    }
    if (has("assignedTo")) {
      const assignee = await resolveAssignee(req, schedule.hotel, body.assignedTo);
      if (!sameId(assignee._id, schedule.assignedTo)) newAssignee = assignee._id;
      schedule.assignedTo = assignee._id || undefined;
      schedule.assignedToName = assignee.fullname || undefined;
    }

    await schedule.save();

    await logActivity({
      hotel: schedule.hotel, company: schedule.company, entityType: "maintenance", entityId: String(schedule._id),
      action: "schedule-updated", description: `Maintenance <strong>${schedule.title}</strong> updated`,
      icon: "Edit", color: "#3b82f6", actor: userId, actorName: userName,
    });
    emitJob(schedule, "updated");
    if (newAssignee) await notifyAssignee(schedule, newAssignee, userId);

    res.json({ success: true, message: "Job updated", data: schedule });
  } catch (err) {
    fail(res, err);
  }
};

// Maintenance staff work on their own jobs or unassigned ones; managers on any.
const assertCanWork = (req, schedule) => {
  const { userId } = getCtx(req);
  if (!isSupervisor(req) && schedule.assignedTo && !sameId(schedule.assignedTo, userId)) {
    throw httpError(409, `${schedule.assignedToName || "Someone else"} has this job.`);
  }
};

/**
 * Start (or resume) a job
 */
export const startMaintenance = async (req, res) => {
  try {
    const { userId, userName } = getCtx(req);
    const current = await findScopedJob(req, req.params.id);
    if (!current) return res.status(404).json({ success: false, message: "Job not found" });
    if (!["scheduled", "overdue", "paused"].includes(current.status)) {
      return res.status(409).json({ success: false, message: current.status === "in-progress" ? "This job is already started." : `This job is ${current.status}.` });
    }
    assertCanWork(req, current);

    const claim = !current.assignedTo && !isSupervisor(req);
    const schedule = await MaintenanceSchedule.findOneAndUpdate(
      { _id: current._id, status: { $in: ["scheduled", "overdue", "paused"] }, ...(claim ? { assignedTo: null } : {}) },
      {
        $set: {
          status: "in-progress",
          startedAt: current.startedAt || new Date(),
          ...(claim ? { assignedTo: userId, assignedToName: userName } : {}),
        },
        $unset: { pausedAt: 1, pausedReason: 1 },
      },
      { new: true },
    );
    if (!schedule) return res.status(409).json({ success: false, message: "Someone else just took this job. Pull to refresh." });

    const blocked = await blockRoom(schedule);

    await logActivity({
      hotel: schedule.hotel, company: schedule.company, entityType: "maintenance", entityId: String(schedule._id),
      action: current.status === "paused" ? "maintenance-resumed" : "maintenance-started",
      description: `${userName || "Staff"} ${current.status === "paused" ? "resumed" : "started"}: <strong>${schedule.title}</strong>${schedule.roomNumber ? ` (Room ${schedule.roomNumber})` : ""}`,
      icon: "Play", color: "#10b981", actor: userId, actorName: userName,
    });
    emitJob(schedule, "started");

    res.json({ success: true, message: current.status === "paused" ? "Job resumed" : "Job started", data: schedule, roomBlocked: blocked });
  } catch (err) {
    fail(res, err);
  }
};

/**
 * Pause a job (waiting for parts, a contractor, the guest to go out...)
 */
export const pauseMaintenance = async (req, res) => {
  try {
    const { userId, userName } = getCtx(req);
    const reason = String(req.body?.reason || "").trim();
    if (reason.length < 3 || reason.length > 300) return res.status(400).json({ success: false, message: "Say why it is on hold (3-300 characters)." });
    const current = await findScopedJob(req, req.params.id);
    if (!current) return res.status(404).json({ success: false, message: "Job not found" });
    if (current.status !== "in-progress") return res.status(409).json({ success: false, message: "Only a job in progress can be put on hold." });
    assertCanWork(req, current);

    const schedule = await MaintenanceSchedule.findOneAndUpdate(
      { _id: current._id, status: "in-progress" },
      { $set: { status: "paused", pausedAt: new Date(), pausedReason: reason } },
      { new: true },
    );
    if (!schedule) return res.status(409).json({ success: false, message: "This job just changed. Pull to refresh." });

    await logActivity({
      hotel: schedule.hotel, company: schedule.company, entityType: "maintenance", entityId: String(schedule._id),
      action: "maintenance-paused", description: `On hold: <strong>${schedule.title}</strong> (${reason.replace(/[<>&"]/g, "")})`,
      icon: "Pause", color: "#f59e0b", actor: userId, actorName: userName,
    });
    emitJob(schedule, "paused");
    res.json({ success: true, message: "Job on hold", data: schedule });
  } catch (err) {
    fail(res, err);
  }
};

/**
 * Finish a job
 */
export const completeMaintenance = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    const { userId, userName } = getCtx(req);
    const body = req.body || {};
    const workPerformed = textOrUndefined(body.workPerformed, 2000, "Work done");
    const issuesFound = textOrUndefined(body.issuesFound, 1000, "Problems found");
    const recommendations = textOrUndefined(body.recommendations, 1000, "Recommendations");
    let actualCost;
    if (body.actualCost !== undefined && body.actualCost !== null && body.actualCost !== "") {
      actualCost = Number(body.actualCost);
      if (!Number.isFinite(actualCost) || actualCost < 0 || actualCost > 10000000) {
        return res.status(400).json({ success: false, message: "Cost must be a number between 0 and 1,00,00,000." });
      }
    }
    const checklist = parseChecklist(body.checklist);

    const current = await findScopedJob(req, req.params.id);
    if (!current) return res.status(404).json({ success: false, message: "Job not found" });
    if (!ACTIVE_JOB.includes(current.status)) return res.status(409).json({ success: false, message: `This job is already ${current.status}.` });
    assertCanWork(req, current);

    let roomFreed = false;
    await session.withTransaction(async () => {
      const schedule = await MaintenanceSchedule.findOne({ _id: current._id, status: { $in: ACTIVE_JOB } }).session(session);
      if (!schedule) throw httpError(409, "This job was just finished by someone else.");
      if (checklist) schedule.checklist = checklist;
      schedule.status = "completed";
      schedule.completedAt = new Date();
      schedule.completedBy = userId;
      schedule.completedByName = userName;
      if (!schedule.assignedTo) { schedule.assignedTo = userId; schedule.assignedToName = userName; }
      if (!schedule.startedAt) schedule.startedAt = schedule.completedAt;
      schedule.workPerformed = workPerformed;
      schedule.issuesFound = issuesFound;
      schedule.recommendations = recommendations;
      if (actualCost !== undefined) schedule.actualCost = actualCost;
      schedule.pausedAt = undefined;
      schedule.pausedReason = undefined;
      await schedule.save({ session });
      roomFreed = await releaseRoom(schedule, session);
    });

    const schedule = await MaintenanceSchedule.findById(current._id);
    let next = null;
    if (schedule.recurring) next = await MaintenanceSchedule.createNextRecurringInstance(schedule._id).catch(() => null);
    if (roomFreed) {
      emitToHotel(String(schedule.hotel), "room-update", { roomId: schedule.room, status: "cleaning" });
      syncRoomCardsSoon({ roomIds: [schedule.room], reason: "after-repair" });
    }

    await logActivity({
      hotel: schedule.hotel, company: schedule.company, entityType: "maintenance", entityId: String(schedule._id),
      action: "maintenance-completed",
      description: `${userName || "Staff"} finished: <strong>${schedule.title}</strong>${schedule.roomNumber ? ` (Room ${schedule.roomNumber})` : ""}`,
      icon: "CheckCircle", color: "#10b981", actor: userId, actorName: userName,
    });
    emitJob(schedule, "completed");
    if (next) emitJob(next, "created");

    res.json({
      success: true,
      message: roomFreed ? `Done. Room ${schedule.roomNumber} is sent for cleaning.` : "Job done",
      data: schedule,
      next: next ? { _id: next._id, scheduledDate: next.scheduledDate } : null,
      roomSentToCleaning: roomFreed,
    });
  } catch (err) {
    fail(res, err);
  } finally {
    session.endSession();
  }
};

/**
 * Cancel a job (managers)
 */
export const cancelMaintenance = async (req, res) => {
  try {
    const { userId, userName } = getCtx(req);
    const reason = textOrUndefined(req.body?.reason, 300, "Reason");
    const current = await findScopedJob(req, req.params.id);
    if (!current) return res.status(404).json({ success: false, message: "Job not found" });
    if (!ACTIVE_JOB.includes(current.status)) return res.status(409).json({ success: false, message: `This job is already ${current.status}.` });

    const schedule = await MaintenanceSchedule.findOneAndUpdate(
      { _id: current._id, status: { $in: ACTIVE_JOB } },
      { $set: { status: "cancelled", cancelledBy: userId, cancellationReason: reason } },
      { new: true },
    );
    if (!schedule) return res.status(409).json({ success: false, message: "This job just changed. Refresh and try again." });

    // A started job had blocked the room; give it back if nothing else holds it.
    let roomFreed = false;
    if (["in-progress", "paused"].includes(current.status)) {
      roomFreed = await releaseRoom(schedule);
      if (roomFreed) {
        emitToHotel(String(schedule.hotel), "room-update", { roomId: schedule.room, status: "cleaning" });
        syncRoomCardsSoon({ roomIds: [schedule.room], reason: "after-repair" });
      }
    }

    await logActivity({
      hotel: schedule.hotel, company: schedule.company, entityType: "maintenance", entityId: String(schedule._id),
      action: "maintenance-cancelled",
      description: `Maintenance cancelled: <strong>${schedule.title}</strong>${reason ? ` (${reason.replace(/[<>&"]/g, "")})` : ""}`,
      icon: "XCircle", color: "#ef4444", actor: userId, actorName: userName,
    });
    emitJob(schedule, "cancelled");

    res.json({ success: true, message: "Job cancelled", data: schedule, roomSentToCleaning: roomFreed });
  } catch (err) {
    fail(res, err);
  }
};

/**
 * Jobs grouped by day for a month
 */
export const getMaintenanceCalendar = async (req, res) => {
  try {
    const year = clampInt(req.query.year, 0, 2000, 2100);
    const month = clampInt(req.query.month, 0, 1, 12);
    const filter = scopeFilter(req);
    if (year && month) {
      filter.scheduledDate = { $gte: new Date(Date.UTC(year, month - 1, 1)), $lt: new Date(Date.UTC(year, month, 1)) };
    }
    const schedules = await MaintenanceSchedule.find(filter).sort({ scheduledDate: 1 }).limit(1000).lean();
    const calendar = {};
    schedules.forEach((s) => {
      const key = new Date(s.scheduledDate).toISOString().split("T")[0];
      (calendar[key] ||= []).push({
        _id: s._id, title: s.title, status: s.status, priority: s.priority,
        roomNumber: s.roomNumber, location: s.location, category: s.category, assignedTo: s.assignedToName,
      });
    });
    res.json({ success: true, data: calendar });
  } catch (err) {
    fail(res, err);
  }
};

/**
 * Past and planned jobs for one room
 */
export const getRoomMaintenanceHistory = async (req, res) => {
  try {
    const { roomId } = req.params;
    if (!isId(roomId)) return res.status(404).json({ success: false, message: "Room not found" });
    const room = await Room.findById(roomId).select("hotel");
    if (!room || !inScope(req, room.hotel)) return res.status(404).json({ success: false, message: "Room not found" });

    const history = await MaintenanceSchedule.find({ room: roomId, hotel: room.hotel })
      .populate("completedBy", "fullname")
      .populate("assignedTo", "fullname")
      .sort({ createdAt: -1 })
      .limit(clampInt(req.query.limit, 20, 1, 100))
      .lean();

    res.json({
      success: true,
      data: history,
      stats: {
        total: history.length,
        completed: history.filter((h) => h.status === "completed").length,
        inProgress: history.filter((h) => h.status === "in-progress").length,
        scheduled: history.filter((h) => h.status === "scheduled").length,
        totalCost: history.reduce((sum, h) => sum + (h.actualCost || 0), 0),
      },
    });
  } catch (err) {
    fail(res, err);
  }
};
