import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  serverTimestamp,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from './firebase';
import { Order, Product, StockMovementLog } from '../types';
import { PluginSiteConfig } from './plugin';
import {
  CustomProductGroup,
  OrderProductOverride,
  resolveOrderToProductGroup,
} from './productConfig';
import { SavedCourierConfig } from './couriers';
import { parseAnyDateToTimestamp } from '../utils/dateGrouping';

export interface CalendarDaySnapshot {
  dateKey: string;
  totalOrders: number;
  totalQuantity: number;
  totalAmount: number;
  productQuantities: Record<string, number>;
  productOrderCounts: Record<string, number>;
}

export interface WorkspaceBackupSettings {
  businessName: string;
  theme: 'dark' | 'light';
  spreadsheetId: string;
  orderSheetTab: string;
  appsScriptUrl: string;
  googleBackupDisabled: boolean;
  selectedCourier: string;
  couriers: SavedCourierConfig[];
  sheetSources: string[];
  directStockBoxes: Array<{ id: string; name: string; stock: number }>;
  inventoryProducts: Product[];
  stockLogs: StockMovementLog[];
}

export interface HydratedCloudWorkspace {
  workspaceFound: boolean;
  settings: Partial<WorkspaceBackupSettings>;
  productGroups: CustomProductGroup[] | null;
  websites: PluginSiteConfig[] | null;
  calendarDays: Record<string, CalendarDaySnapshot>;
  orderOverrides: Record<string, OrderProductOverride>;
  manualOrders: Order[];
}

const trunc = (val: unknown, max: number): string => {
  const s = String(val ?? '').trim();
  return s.length > max ? s.slice(0, max) : s;
};

export const toSafeDocId = (raw: string): string => {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return `item_${Date.now()}`;
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned;
};

const isSafeDateKey = (k: string): boolean => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(k);

const isCompleteStatus = (status?: string): boolean => {
  if (!status) return false;
  const s = String(status).trim().toLowerCase();
  if (s.includes('incomplete') || s.includes('not complete')) return false;
  return s.includes('complete') || s.includes('comp') || s.includes('কমপ্লিট');
};

/**
 * Recursively strips undefined values and non-finite numbers so Firestore never rejects writes.
 * Also strips base64 data URLs from nested image fields to keep docs compact.
 */
const sanitizeForFirestore = (val: any, maxStringLen = 300): any => {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    if (val.startsWith('data:image/')) return '';
    return val.length > maxStringLen ? val.slice(0, maxStringLen) : val;
  }
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'boolean') return val;
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeForFirestore(item, maxStringLen));
  }
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    Object.entries(val).forEach(([k, v]) => {
      if (v === undefined) return;
      out[k] = sanitizeForFirestore(v, maxStringLen);
    });
    return out;
  }
  return String(val);
};

export const computeCalendarDaysFromOrders = (
  orders: Order[],
  groups: CustomProductGroup[]
): Record<string, CalendarDaySnapshot> => {
  const map: Record<string, CalendarDaySnapshot> = {};

  (orders || []).forEach((order) => {
    const statusValue = order.status || (order as any).order_status || '';
    if (!isCompleteStatus(statusValue)) return;

    const raw = order.rawDate || order.date;
    const { dateObj } = parseAnyDateToTimestamp(raw);
    if (!dateObj || isNaN(dateObj.getTime())) return;

    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    const dateKey = `${y}-${m}-${d}`;
    if (!isSafeDateKey(dateKey)) return;

    let orderQty = Number(order.quantity);
    if (isNaN(orderQty) || orderQty <= 0) {
      if (order.items && order.items.length > 0) {
        orderQty = order.items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
      } else {
        orderQty = 1;
      }
    }

    const amount = Math.max(0, Number(order.amount || order.total || 0) || 0);
    const resolved = resolveOrderToProductGroup(order, groups);
    const productName = trunc(resolved ? resolved.name : 'No Sellect', 120) || 'No Sellect';

    if (!map[dateKey]) {
      map[dateKey] = {
        dateKey,
        totalOrders: 0,
        totalQuantity: 0,
        totalAmount: 0,
        productQuantities: {},
        productOrderCounts: {},
      };
    }

    const entry = map[dateKey];
    entry.totalOrders += 1;
    entry.totalQuantity += orderQty;
    entry.totalAmount += amount;
    entry.productQuantities[productName] = (entry.productQuantities[productName] || 0) + orderQty;
    entry.productOrderCounts[productName] = (entry.productOrderCounts[productName] || 0) + 1;
  });

  return map;
};

// Per-user session tracking to avoid redundant Firestore writes and respect immutable createdAt
const knownStateByUid = new Map<
  string,
  {
    workspaceExists: boolean;
    productGroupIds: Set<string>;
    websiteIds: Set<string>;
    calendarDayKeys: Set<string>;
    overrideDocIds: Set<string>;
    manualOrderDocIds: Set<string>;
    lastHashes: Record<string, string>;
  }
>();

const getUserTrack = (uid: string) => {
  let track = knownStateByUid.get(uid);
  if (!track) {
    track = {
      workspaceExists: false,
      productGroupIds: new Set<string>(),
      websiteIds: new Set<string>(),
      calendarDayKeys: new Set<string>(),
      overrideDocIds: new Set<string>(),
      manualOrderDocIds: new Set<string>(),
      lastHashes: {},
    };
    knownStateByUid.set(uid, track);
  }
  return track;
};

export const resetUserFirestoreSyncCache = (uid?: string) => {
  if (uid) {
    knownStateByUid.delete(uid);
  } else {
    knownStateByUid.clear();
  }
};

const buildWorkspacePayload = (
  uid: string,
  userEmail: string | null | undefined,
  userName: string | null | undefined,
  settings: WorkspaceBackupSettings
) => {
  const safeCouriers = (settings.couriers || [])
    .slice(0, 25)
    .map((c) => sanitizeForFirestore(c, 200));

  const safeSources = Array.from(
    new Set((settings.sheetSources || []).map((s) => trunc(s, 80)).filter(Boolean))
  ).slice(0, 50);

  const safeBoxes = (settings.directStockBoxes || [])
    .slice(0, 60)
    .map((b) => ({
      id: trunc(b.id, 80),
      name: trunc(b.name, 120),
      stock: Math.max(0, Number(b.stock) || 0),
    }));

  const safeProducts = (settings.inventoryProducts || [])
    .slice(0, 100)
    .map((p, idx) =>
      sanitizeForFirestore(
        {
          id: p.id,
          name: p.name,
          category: p.category || '',
          regularPrice: Number(p.regularPrice) || 0,
          salePrice: p.salePrice !== undefined ? Number(p.salePrice) || 0 : null,
          stock: Number(p.stock) || 0,
          status: p.status || 'publish',
          description: p.description || '',
          image: p.image && !p.image.startsWith('data:image/') ? p.image : '',
          rowIndex: Number(p.rowIndex) || idx + 2,
        },
        200
      )
    );

  const safeLogs = (settings.stockLogs || [])
    .slice(0, 100)
    .map((l) => sanitizeForFirestore(l, 150));

  return {
    ownerId: uid,
    email: trunc(userEmail || '', 160),
    displayName: trunc(userName || '', 120),
    businessName: trunc(settings.businessName || '', 120),
    theme: settings.theme === 'light' ? 'light' : 'dark',
    spreadsheetId: trunc(settings.spreadsheetId || '', 128),
    orderSheetTab: trunc(settings.orderSheetTab || 'Sheet2', 64),
    appsScriptUrl: trunc(settings.appsScriptUrl || '', 512),
    googleBackupDisabled: Boolean(settings.googleBackupDisabled),
    selectedCourier: trunc(settings.selectedCourier || 'steadfast', 64),
    couriers: safeCouriers,
    sheetSources: safeSources,
    directStockBoxes: safeBoxes,
    inventoryProducts: safeProducts,
    stockLogs: safeLogs,
  };
};

export const ensureUserWorkspaceDoc = async (
  user: User,
  settings: WorkspaceBackupSettings
): Promise<boolean> => {
  if (!user?.uid) return false;
  const track = getUserTrack(user.uid);
  const path = `users/${user.uid}`;
  const docRef = doc(db, 'users', user.uid);

  let snap;
  try {
    snap = await getDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (snap.exists()) {
    track.workspaceExists = true;
    return true;
  }

  if (!user.emailVerified) {
    return false;
  }

  const payload = buildWorkspacePayload(user.uid, user.email, user.displayName, settings);
  try {
    await setDoc(docRef, {
      ...payload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    track.workspaceExists = true;
    track.lastHashes.workspace = JSON.stringify(payload);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
};

export const hydrateUserWorkspaceFromFirestore = async (
  user: User,
  localSettings: WorkspaceBackupSettings
): Promise<HydratedCloudWorkspace> => {
  const track = getUserTrack(user.uid);
  const userPath = `users/${user.uid}`;
  const userDocRef = doc(db, 'users', user.uid);

  let userSnap;
  try {
    userSnap = await getDoc(userDocRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!userSnap.exists()) {
    // Brand-new account in Firestore
    if (user.emailVerified) {
      await ensureUserWorkspaceDoc(user, localSettings);
    }
    return {
      workspaceFound: false,
      settings: {},
      productGroups: null,
      websites: null,
      calendarDays: {},
      orderOverrides: {},
      manualOrders: [],
    };
  }

  track.workspaceExists = true;
  const d = userSnap.data() || {};

  const groupsPath = `users/${user.uid}/productGroups`;
  const sitesPath = `users/${user.uid}/websites`;
  const calPath = `users/${user.uid}/calendarDays`;
  const ovPath = `users/${user.uid}/orderOverrides`;
  const moPath = `users/${user.uid}/manualOrders`;

  const [groupsSnap, sitesSnap, calSnap, ovSnap, moSnap] = await Promise.all([
    getDocs(query(collection(db, groupsPath), where('ownerId', '==', user.uid), limit(200))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, groupsPath)
    ),
    getDocs(query(collection(db, sitesPath), where('ownerId', '==', user.uid), limit(50))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, sitesPath)
    ),
    getDocs(query(collection(db, calPath), where('ownerId', '==', user.uid), limit(365))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, calPath)
    ),
    getDocs(query(collection(db, ovPath), where('ownerId', '==', user.uid), limit(300))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, ovPath)
    ),
    getDocs(query(collection(db, moPath), where('ownerId', '==', user.uid), limit(300))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, moPath)
    ),
  ]);

  track.productGroupIds.clear();
  const productGroupsList: Array<{ sortOrder: number; group: CustomProductGroup }> = [];
  groupsSnap.forEach((docSnap) => {
    track.productGroupIds.add(docSnap.id);
    const g = docSnap.data();
    productGroupsList.push({
      sortOrder: Number(g.sortOrder) || 0,
      group: {
        id: String(g.id || docSnap.id),
        name: String(g.name || '').trim(),
        invoice: g.invoice ? String(g.invoice).trim() : undefined,
        subNames: Array.isArray(g.subNames) ? g.subNames.map((s: any) => String(s || '').trim()).filter(Boolean) : [],
        stock: typeof g.stock === 'number' ? g.stock : undefined,
      },
    });
  });
  productGroupsList.sort((a, b) => a.sortOrder - b.sortOrder);

  track.websiteIds.clear();
  const websitesList: Array<{ sortOrder: number; site: PluginSiteConfig }> = [];
  sitesSnap.forEach((docSnap) => {
    track.websiteIds.add(docSnap.id);
    const s = docSnap.data();
    websitesList.push({
      sortOrder: Number(s.sortOrder) || 0,
      site: {
        id: String(s.id || docSnap.id),
        name: String(s.name || ''),
        url: String(s.url || ''),
        key: String(s.apiKey || ''),
      },
    });
  });
  websitesList.sort((a, b) => a.sortOrder - b.sortOrder);

  track.calendarDayKeys.clear();
  const calendarDays: Record<string, CalendarDaySnapshot> = {};
  calSnap.forEach((docSnap) => {
    track.calendarDayKeys.add(docSnap.id);
    const c = docSnap.data();
    const dateKey = String(c.dateKey || docSnap.id);
    if (isSafeDateKey(dateKey)) {
      calendarDays[dateKey] = {
        dateKey,
        totalOrders: Number(c.totalOrders) || 0,
        totalQuantity: Number(c.totalQuantity) || 0,
        totalAmount: Number(c.totalAmount) || 0,
        productQuantities: (c.productQuantities && typeof c.productQuantities === 'object' ? c.productQuantities : {}) as Record<string, number>,
        productOrderCounts: (c.productOrderCounts && typeof c.productOrderCounts === 'object' ? c.productOrderCounts : {}) as Record<string, number>,
      };
    }
  });

  track.overrideDocIds.clear();
  const orderOverrides: Record<string, OrderProductOverride> = {};
  ovSnap.forEach((docSnap) => {
    track.overrideDocIds.add(docSnap.id);
    const ov = docSnap.data();
    const origKey = String(ov.overrideKey || docSnap.id).trim();
    if (origKey && ov.groupId && ov.groupName) {
      orderOverrides[origKey] = {
        groupId: String(ov.groupId),
        groupName: String(ov.groupName),
        productName: String(ov.productName || ov.groupName),
        updatedAt: Date.now(),
      };
    }
  });

  track.manualOrderDocIds.clear();
  const manualOrders: Order[] = [];
  moSnap.forEach((docSnap) => {
    track.manualOrderDocIds.add(docSnap.id);
    const m = docSnap.data();
    if (m.orderId) {
      manualOrders.push({
        id: String(m.orderId),
        date: String(m.date || ''),
        rawDate: String(m.rawDate || m.date || ''),
        customerName: String(m.customerName || ''),
        customerPhone: String(m.customerPhone || ''),
        customerAddress: String(m.customerAddress || ''),
        product: String(m.product || ''),
        variant: String(m.variant || ''),
        source: String(m.source || 'Website'),
        status: (m.status || 'Complete') as any,
        amount: Number(m.amount) || 0,
        total: Number(m.amount) || 0,
        quantity: Math.max(1, Number(m.quantity) || 1),
        notes: m.notes ? String(m.notes) : undefined,
        pluginSiteId: m.pluginSiteId ? String(m.pluginSiteId) : undefined,
        manualProductGroupId: m.manualProductGroupId ? String(m.manualProductGroupId) : undefined,
        manualProductName: m.manualProductName ? String(m.manualProductName) : undefined,
        isLocalOrder: true,
      });
    }
  });

  return {
    workspaceFound: true,
    settings: {
      businessName: typeof d.businessName === 'string' ? d.businessName : undefined,
      theme: d.theme === 'light' || d.theme === 'dark' ? d.theme : undefined,
      spreadsheetId: typeof d.spreadsheetId === 'string' ? d.spreadsheetId : undefined,
      orderSheetTab: typeof d.orderSheetTab === 'string' ? d.orderSheetTab : undefined,
      appsScriptUrl: typeof d.appsScriptUrl === 'string' ? d.appsScriptUrl : undefined,
      googleBackupDisabled: typeof d.googleBackupDisabled === 'boolean' ? d.googleBackupDisabled : undefined,
      selectedCourier: typeof d.selectedCourier === 'string' ? d.selectedCourier : undefined,
      couriers: Array.isArray(d.couriers) ? d.couriers : undefined,
      sheetSources: Array.isArray(d.sheetSources) ? d.sheetSources : undefined,
      directStockBoxes: Array.isArray(d.directStockBoxes) ? d.directStockBoxes : undefined,
      inventoryProducts: Array.isArray(d.inventoryProducts) ? d.inventoryProducts : undefined,
      stockLogs: Array.isArray(d.stockLogs) ? d.stockLogs : undefined,
    },
    productGroups: productGroupsList.length > 0 ? productGroupsList.map((x) => x.group) : null,
    websites: websitesList.length > 0 ? websitesList.map((x) => x.site) : null,
    calendarDays,
    orderOverrides,
    manualOrders,
  };
};

export const syncWorkspaceSettingsToFirestore = async (
  user: User,
  settings: WorkspaceBackupSettings,
  force = false
): Promise<void> => {
  if (!user?.uid || !user.emailVerified) return;
  const track = getUserTrack(user.uid);
  const payload = buildWorkspacePayload(user.uid, user.email, user.displayName, settings);
  const hash = JSON.stringify(payload);
  if (!force && track.lastHashes.workspace === hash) return;

  const ready = await ensureUserWorkspaceDoc(user, settings);
  if (!ready) return;

  const path = `users/${user.uid}`;
  const docRef = doc(db, 'users', user.uid);
  try {
    const { ownerId: _o, ...mutable } = payload;
    await updateDoc(docRef, {
      ...mutable,
      updatedAt: serverTimestamp(),
    });
    track.lastHashes.workspace = hash;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
};

export const syncProductGroupsToFirestore = async (
  user: User,
  groups: CustomProductGroup[],
  settingsForBootstrap: WorkspaceBackupSettings,
  force = false
): Promise<void> => {
  if (!user?.uid || !user.emailVerified) return;
  const track = getUserTrack(user.uid);
  const sanitized = (groups || [])
    .filter((g) => g && String(g.name || '').trim())
    .slice(0, 200)
    .map((g, idx) => {
      const safeId = toSafeDocId(g.id || `prod-${idx + 1}`);
      const subNames = Array.from(
        new Set((g.subNames || []).map((s) => trunc(s, 120)).filter(Boolean))
      ).slice(0, 150);
      const docData: Record<string, any> = {
        id: safeId,
        ownerId: user.uid,
        name: trunc(g.name, 150),
        subNames,
        sortOrder: idx,
      };
      if (g.invoice && String(g.invoice).trim()) {
        docData.invoice = trunc(g.invoice, 100);
      }
      if (typeof g.stock === 'number' && !isNaN(g.stock) && g.stock >= 0) {
        docData.stock = g.stock;
      }
      return { safeId, docData };
    });

  const hash = JSON.stringify(sanitized);
  if (!force && track.lastHashes.productGroups === hash) return;

  const ready = await ensureUserWorkspaceDoc(user, settingsForBootstrap);
  if (!ready) return;

  const basePath = `users/${user.uid}/productGroups`;
  const nextIds = new Set(sanitized.map((x) => x.safeId));

  for (const existingId of Array.from(track.productGroupIds)) {
    if (!nextIds.has(existingId)) {
      try {
        await deleteDoc(doc(db, basePath, existingId));
        track.productGroupIds.delete(existingId);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `${basePath}/${existingId}`);
      }
    }
  }

  for (const { safeId, docData } of sanitized) {
    const docRef = doc(db, basePath, safeId);
    const existsKnown = track.productGroupIds.has(safeId);
    try {
      if (existsKnown) {
        const updatePayload: Record<string, any> = {
          name: docData.name,
          subNames: docData.subNames,
          sortOrder: docData.sortOrder,
          updatedAt: serverTimestamp(),
        };
        if (docData.invoice !== undefined) updatePayload.invoice = docData.invoice;
        if (docData.stock !== undefined) updatePayload.stock = docData.stock;
        await updateDoc(docRef, updatePayload);
      } else {
        await setDoc(docRef, {
          ...docData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        track.productGroupIds.add(safeId);
      }
    } catch (error) {
      handleFirestoreError(
        error,
        existsKnown ? OperationType.UPDATE : OperationType.CREATE,
        `${basePath}/${safeId}`
      );
    }
  }

  track.lastHashes.productGroups = hash;
};

export const syncWebsitesToFirestore = async (
  user: User,
  sites: PluginSiteConfig[],
  settingsForBootstrap: WorkspaceBackupSettings,
  force = false
): Promise<void> => {
  if (!user?.uid || !user.emailVerified) return;
  const track = getUserTrack(user.uid);
  const sanitized = (sites || [])
    .filter((s) => s && (String(s.url || '').trim() || String(s.key || '').trim() || String(s.name || '').trim()))
    .slice(0, 50)
    .map((s, idx) => {
      const safeId = toSafeDocId(s.id || `site-${idx + 1}`);
      return {
        safeId,
        docData: {
          id: safeId,
          ownerId: user.uid,
          name: trunc(s.name || '', 120),
          url: trunc(s.url || '', 300),
          apiKey: trunc(s.key || '', 200),
          sortOrder: idx,
        },
      };
    });

  const hash = JSON.stringify(sanitized);
  if (!force && track.lastHashes.websites === hash) return;

  const ready = await ensureUserWorkspaceDoc(user, settingsForBootstrap);
  if (!ready) return;

  const basePath = `users/${user.uid}/websites`;
  const nextIds = new Set(sanitized.map((x) => x.safeId));

  for (const existingId of Array.from(track.websiteIds)) {
    if (!nextIds.has(existingId)) {
      try {
        await deleteDoc(doc(db, basePath, existingId));
        track.websiteIds.delete(existingId);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `${basePath}/${existingId}`);
      }
    }
  }

  for (const { safeId, docData } of sanitized) {
    const docRef = doc(db, basePath, safeId);
    const existsKnown = track.websiteIds.has(safeId);
    try {
      if (existsKnown) {
        await updateDoc(docRef, {
          name: docData.name,
          url: docData.url,
          apiKey: docData.apiKey,
          sortOrder: docData.sortOrder,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(docRef, {
          ...docData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        track.websiteIds.add(safeId);
      }
    } catch (error) {
      handleFirestoreError(
        error,
        existsKnown ? OperationType.UPDATE : OperationType.CREATE,
        `${basePath}/${safeId}`
      );
    }
  }

  track.lastHashes.websites = hash;
};

export const syncCalendarDaysToFirestore = async (
  user: User,
  calendarDays: Record<string, CalendarDaySnapshot>,
  settingsForBootstrap: WorkspaceBackupSettings,
  force = false
): Promise<void> => {
  if (!user?.uid || !user.emailVerified) return;
  const track = getUserTrack(user.uid);
  const entries = Object.values(calendarDays || {})
    .filter((d) => isSafeDateKey(d.dateKey))
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
    .slice(0, 180)
    .map((d) => {
      const pQty: Record<string, number> = {};
      const pCnt: Record<string, number> = {};
      Object.entries(d.productQuantities || {})
        .slice(0, 200)
        .forEach(([k, v]) => {
          const cleanKey = trunc(k, 120);
          if (cleanKey) pQty[cleanKey] = Math.max(0, Number(v) || 0);
        });
      Object.entries(d.productOrderCounts || {})
        .slice(0, 200)
        .forEach(([k, v]) => {
          const cleanKey = trunc(k, 120);
          if (cleanKey) pCnt[cleanKey] = Math.max(0, Number(v) || 0);
        });
      return {
        dateKey: d.dateKey,
        ownerId: user.uid,
        totalOrders: Math.max(0, Number(d.totalOrders) || 0),
        totalQuantity: Math.max(0, Number(d.totalQuantity) || 0),
        totalAmount: Math.max(0, Number(d.totalAmount) || 0),
        productQuantities: pQty,
        productOrderCounts: pCnt,
      };
    });

  if (entries.length === 0) return;

  const prevPerDay: Record<string, string> = (() => {
    try {
      return track.lastHashes.calendarDaysMap ? JSON.parse(track.lastHashes.calendarDaysMap) : {};
    } catch {
      return {};
    }
  })();

  const changedDays = entries.filter((e) => {
    const h = JSON.stringify(e);
    return force || prevPerDay[e.dateKey] !== h;
  });

  if (changedDays.length === 0) return;

  const ready = await ensureUserWorkspaceDoc(user, settingsForBootstrap);
  if (!ready) return;

  const basePath = `users/${user.uid}/calendarDays`;
  for (const dayDoc of changedDays) {
    const docRef = doc(db, basePath, dayDoc.dateKey);
    const existsKnown = track.calendarDayKeys.has(dayDoc.dateKey);
    try {
      if (existsKnown) {
        await updateDoc(docRef, {
          totalOrders: dayDoc.totalOrders,
          totalQuantity: dayDoc.totalQuantity,
          totalAmount: dayDoc.totalAmount,
          productQuantities: dayDoc.productQuantities,
          productOrderCounts: dayDoc.productOrderCounts,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(docRef, {
          ...dayDoc,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        track.calendarDayKeys.add(dayDoc.dateKey);
      }
      prevPerDay[dayDoc.dateKey] = JSON.stringify(dayDoc);
    } catch (error) {
      handleFirestoreError(
        error,
        existsKnown ? OperationType.UPDATE : OperationType.CREATE,
        `${basePath}/${dayDoc.dateKey}`
      );
    }
  }

  track.lastHashes.calendarDaysMap = JSON.stringify(prevPerDay);
};

export const syncOrderOverridesToFirestore = async (
  user: User,
  overridesMap: Record<string, OrderProductOverride>,
  settingsForBootstrap: WorkspaceBackupSettings,
  force = false
): Promise<void> => {
  if (!user?.uid || !user.emailVerified) return;
  const track = getUserTrack(user.uid);
  const sanitized = Object.entries(overridesMap || {})
    .filter(([k, v]) => k && v && v.groupId && v.groupName)
    .slice(0, 300)
    .map(([origKey, v]) => {
      const safeId = toSafeDocId(origKey);
      return {
        safeId,
        docData: {
          overrideKey: trunc(origKey, 160),
          ownerId: user.uid,
          groupId: trunc(v.groupId, 128),
          groupName: trunc(v.groupName, 150),
          productName: trunc(v.productName || v.groupName, 200),
        },
      };
    });

  const hash = JSON.stringify(sanitized);
  if (!force && track.lastHashes.overrides === hash) return;

  const ready = await ensureUserWorkspaceDoc(user, settingsForBootstrap);
  if (!ready) return;

  const basePath = `users/${user.uid}/orderOverrides`;
  const nextIds = new Set(sanitized.map((x) => x.safeId));

  for (const existingId of Array.from(track.overrideDocIds)) {
    if (!nextIds.has(existingId)) {
      try {
        await deleteDoc(doc(db, basePath, existingId));
        track.overrideDocIds.delete(existingId);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `${basePath}/${existingId}`);
      }
    }
  }

  for (const { safeId, docData } of sanitized) {
    const docRef = doc(db, basePath, safeId);
    const existsKnown = track.overrideDocIds.has(safeId);
    try {
      if (existsKnown) {
        await updateDoc(docRef, {
          groupId: docData.groupId,
          groupName: docData.groupName,
          productName: docData.productName,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(docRef, {
          ...docData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        track.overrideDocIds.add(safeId);
      }
    } catch (error) {
      handleFirestoreError(
        error,
        existsKnown ? OperationType.UPDATE : OperationType.CREATE,
        `${basePath}/${safeId}`
      );
    }
  }

  track.lastHashes.overrides = hash;
};

export const syncManualOrdersToFirestore = async (
  user: User,
  orders: Order[],
  settingsForBootstrap: WorkspaceBackupSettings,
  force = false
): Promise<void> => {
  if (!user?.uid || !user.emailVerified) return;
  const track = getUserTrack(user.uid);
  const localOrders = (orders || []).filter((o) => Boolean(o.isLocalOrder)).slice(0, 300);

  const sanitized = localOrders.map((o, idx) => {
    const orderId = trunc(o.id || `LOCAL-${idx + 1}`, 128);
    const safeId = toSafeDocId(orderId);
    const docData: Record<string, any> = {
      orderId,
      ownerId: user.uid,
      date: trunc(o.date || '', 40),
      rawDate: trunc(o.rawDate || o.date || '', 64),
      customerName: trunc(o.customerName || '', 160),
      customerPhone: trunc(o.customerPhone || '', 40),
      customerAddress: trunc(o.customerAddress || '', 400),
      product: trunc(o.product || '', 200),
      variant: trunc(o.variant || '', 150),
      source: trunc(o.source || 'Website', 80),
      status: trunc(o.status || 'Complete', 40) || 'Complete',
      amount: Math.max(0, Number(o.amount || o.total || 0) || 0),
      quantity: Math.max(1, Number(o.quantity) || 1),
      notes: trunc(o.notes || '', 400),
      pluginSiteId: trunc(o.pluginSiteId || '', 128),
      manualProductGroupId: trunc(o.manualProductGroupId || '', 128),
      manualProductName: trunc(o.manualProductName || '', 150),
    };
    return { safeId, docData };
  });

  const hash = JSON.stringify(sanitized);
  if (!force && track.lastHashes.manualOrders === hash) return;

  const ready = await ensureUserWorkspaceDoc(user, settingsForBootstrap);
  if (!ready) return;

  const basePath = `users/${user.uid}/manualOrders`;
  const nextIds = new Set(sanitized.map((x) => x.safeId));

  for (const existingId of Array.from(track.manualOrderDocIds)) {
    if (!nextIds.has(existingId)) {
      try {
        await deleteDoc(doc(db, basePath, existingId));
        track.manualOrderDocIds.delete(existingId);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `${basePath}/${existingId}`);
      }
    }
  }

  for (const { safeId, docData } of sanitized) {
    const docRef = doc(db, basePath, safeId);
    const existsKnown = track.manualOrderDocIds.has(safeId);
    try {
      if (existsKnown) {
        const { orderId: _oid, ownerId: _owner, ...mutable } = docData;
        await updateDoc(docRef, {
          ...mutable,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(docRef, {
          ...docData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        track.manualOrderDocIds.add(safeId);
      }
    } catch (error) {
      handleFirestoreError(
        error,
        existsKnown ? OperationType.UPDATE : OperationType.CREATE,
        `${basePath}/${safeId}`
      );
    }
  }

  track.lastHashes.manualOrders = hash;
};

export const backupAllToFirestoreNow = async (
  user: User,
  params: {
    settings: WorkspaceBackupSettings;
    productGroups: CustomProductGroup[];
    websites: PluginSiteConfig[];
    calendarDays: Record<string, CalendarDaySnapshot>;
    orderOverrides: Record<string, OrderProductOverride>;
    orders: Order[];
  },
  force = true
): Promise<void> => {
  if (!user?.uid || !user.emailVerified) return;
  await ensureUserWorkspaceDoc(user, params.settings);
  await Promise.all([
    syncWorkspaceSettingsToFirestore(user, params.settings, force),
    syncProductGroupsToFirestore(user, params.productGroups, params.settings, force),
    syncWebsitesToFirestore(user, params.websites, params.settings, force),
    syncCalendarDaysToFirestore(user, params.calendarDays, params.settings, force),
    syncOrderOverridesToFirestore(user, params.orderOverrides, params.settings, force),
    syncManualOrdersToFirestore(user, params.orders, params.settings, force),
  ]);
};
