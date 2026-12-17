import React, { useState, useEffect } from 'react';
import {
  X,
  RefreshCw,
  CheckCircle2,
  Plus,
  Trash2,
  Globe,
  KeyRound,
  Eye,
  EyeOff,
  PlugZap,
  Edit3,
  Check,
  FileSpreadsheet,
  Link2,
  LogIn,
  LogOut,
  Sun,
  Moon,
  ShieldCheck,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  PluginSiteConfig,
  getPluginSites,
  savePluginSites,
} from '../services/plugin';
import {
  extractSpreadsheetId,
  getAppsScriptUrl,
} from '../services/sheets';

interface SheetSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  spreadsheetId: string;
  onUpdateSpreadsheetId: (id: string) => void;
  user: User | null;
  onSignIn: () => void;
  onSignOut: () => void;
  isAuthLoading: boolean;
  onSyncNow: () => void;
  isSyncing: boolean;
  onOpenAuthHelp?: () => void;
  selectedTab?: string;
  onUpdateSelectedTab?: (tab: string) => void;
  theme?: 'dark' | 'light';
  onToggleTheme?: () => void;
  onBackupNow?: () => void;
  isBackingUp?: boolean;
}

const createEmptySite = (index: number): PluginSiteConfig => ({
  id: `site-${Date.now()}-${index}`,
  name: '',
  url: '',
  key: '',
});

const BACKUP_DISABLED_KEY = 'app_google_sheet_backup_disabled';

export const SheetSettingsModal: React.FC<SheetSettingsModalProps> = ({
  isOpen,
  onClose,
  spreadsheetId,
  onUpdateSpreadsheetId,
  user,
  onSignIn,
  onSignOut,
  isAuthLoading,
  onSyncNow,
  isSyncing,
  selectedTab = 'Sheet2',
  onUpdateSelectedTab,
  theme = 'dark',
  onToggleTheme,
  onBackupNow,
  isBackingUp = false,
}) => {
  const [sites, setSites] = useState<PluginSiteConfig[]>(() => getPluginSites());
  const [editingSiteIds, setEditingSiteIds] = useState<Record<string, boolean>>({});
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Google Sheet Backup configuration state
  const [sheetIdInput, setSheetIdInput] = useState<string>(spreadsheetId || '');
  const [sheetTabInput, setSheetTabInput] = useState<string>(selectedTab || 'Sheet2');
  const [appsScriptInput, setAppsScriptInput] = useState<string>(() => getAppsScriptUrl() || '');
  const [isEditingSheet, setIsEditingSheet] = useState<boolean>(false);

  const buildInitialEditingMap = (list: PluginSiteConfig[]) => {
    const map: Record<string, boolean> = {};
    list.forEach((s) => {
      const connected = !!String(s.url || '').trim() && !!String(s.key || '').trim();
      if (!connected) {
        map[s.id] = true;
      }
    });
    return map;
  };

  useEffect(() => {
    if (!isOpen) return;
    const localSites = getPluginSites();
    const initialList = localSites.length > 0 ? localSites : [createEmptySite(1)];
    setSites(initialList);
    setEditingSiteIds(buildInitialEditingMap(initialList));

    const isBackupDisabled =
      typeof window !== 'undefined' && localStorage.getItem(BACKUP_DISABLED_KEY) === '1';
    const initialSheetId = isBackupDisabled ? '' : String(spreadsheetId || '').trim();
    const savedScript =
      typeof window !== 'undefined' ? localStorage.getItem('apps_script_url') : null;
    const initialScript = isBackupDisabled
      ? ''
      : savedScript !== null
      ? savedScript.trim()
      : getAppsScriptUrl() || '';
    const initialTab = String(selectedTab || 'Sheet2').trim() || 'Sheet2';

    setSheetIdInput(initialSheetId);
    setAppsScriptInput(initialScript);
    setSheetTabInput(initialTab);
    setIsEditingSheet(!(initialSheetId || initialScript));

    // Merge server-saved pluginSites URLs/names and sheet backup defaults if local values are empty
    fetch('/api/config')
      .then((r) => {
        if (!r.ok) return null;
        const ct = r.headers.get('content-type') || '';
        return ct.includes('application/json') ? r.json() : null;
      })
      .then((cfg) => {
        if (!cfg) return;
        const hasLocalFilled = localSites.some((s) => s.url || s.key);
        if (!hasLocalFilled && Array.isArray(cfg.pluginSites) && cfg.pluginSites.length > 0) {
          const mergedList = cfg.pluginSites.map((s: any, idx: number) => ({
            id: String(s?.id || `site-${idx + 1}`),
            name: String(s?.name || ''),
            url: String(s?.url || ''),
            key: '',
          }));
          setSites(mergedList);
          setEditingSiteIds(buildInitialEditingMap(mergedList));
        } else if (!hasLocalFilled && cfg.pluginUrl) {
          const fallbackList = [{ id: 'site-1', name: '', url: String(cfg.pluginUrl), key: '' }];
          setSites(fallbackList);
          setEditingSiteIds(buildInitialEditingMap(fallbackList));
        }

        if (!isBackupDisabled) {
          let resolvedSheet = initialSheetId;
          let resolvedScript = initialScript;
          if (!resolvedSheet && cfg.spreadsheetId) {
            resolvedSheet = String(cfg.spreadsheetId).trim();
            setSheetIdInput(resolvedSheet);
          }
          if (!resolvedScript && cfg.appsScriptUrl) {
            resolvedScript = String(cfg.appsScriptUrl).trim();
            setAppsScriptInput(resolvedScript);
          }
          if (!selectedTab && cfg.orderSheetTab) {
            setSheetTabInput(String(cfg.orderSheetTab).trim());
          }
          if (resolvedSheet || resolvedScript) {
            setIsEditingSheet(false);
          }
        }
      })
      .catch(() => {});
  }, [isOpen]);

  if (!isOpen) return null;

  const handleAddSite = () => {
    const newSite = createEmptySite(sites.length + 1);
    setSites((prev) => [...prev, newSite]);
    setEditingSiteIds((prev) => ({ ...prev, [newSite.id]: true }));
  };

  const handleEditSite = (id: string) => {
    setEditingSiteIds((prev) => ({ ...prev, [id]: true }));
  };

  const handleCollapseSite = (id: string) => {
    setEditingSiteIds((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleUpdateSite = (id: string, field: keyof PluginSiteConfig, value: string) => {
    setSites((prev) =>
      prev.map((site) => (site.id === id ? { ...site, [field]: value } : site))
    );
  };

  const handleRemoveSite = (id: string) => {
    // the first connected website owns the webhook URL: warn before removing it
    const saved = getPluginSites().filter((s) => s.url.trim() && s.key.trim());
    if (saved[0]?.id === id) {
      const next = sites.find((s) => s.id !== id && s.url.trim() && s.key.trim());
      const ok = window.confirm(
        `⚠️ এই ওয়েবসাইটের URL দিয়েই ওয়েবহুক আসছে।\n\nমুছে Save করলে ওয়েবহুক URL বদলে ${next ? next.url + ' সাইটের হবে' : 'যাবে (আর কোনো সাইট নেই)'}। কুরিয়ারের ড্যাশবোর্ডে অবশ্যই নতুন URL বসাতে হবে।\n\nমুছবেন?`
      );
      if (!ok) return;
    }
    setSites((prev) => {
      if (prev.length <= 1) {
        const cleared = { ...prev[0], name: '', url: '', key: '' };
        setEditingSiteIds({ [cleared.id]: true });
        return [cleared];
      }
      return prev.filter((site) => site.id !== id);
    });
  };

  const handleClearSheetBackup = () => {
    setSheetIdInput('');
    setAppsScriptInput('');
    setSheetTabInput('Sheet2');
    setIsEditingSheet(true);
  };

  const toggleKeyVisibility = (id: string) => {
    setVisibleKeys((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const isSheetConnected = !!sheetIdInput.trim() || !!appsScriptInput.trim();

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const cleanedSites = sites.map((s, idx) => ({
        id: s.id || `site-${idx + 1}`,
        name: (s.name || '').trim(),
        url: (s.url || '').trim().replace(/\/+$/, ''),
        key: (s.key || '').trim(),
      }));

      savePluginSites(cleanedSites);
      setSites(cleanedSites);
      setEditingSiteIds(buildInitialEditingMap(cleanedSites));

      // Save Google Sheet Backup connection (does NOT force reading data from sheet into the app)
      const cleanSheetId = sheetIdInput.trim() ? extractSpreadsheetId(sheetIdInput) : '';
      const cleanTab = sheetTabInput.trim() || 'Sheet2';
      const cleanScriptUrl = appsScriptInput.trim();
      const hasSheetBackup = !!cleanSheetId || !!cleanScriptUrl;

      if (typeof window !== 'undefined') {
        if (hasSheetBackup) {
          localStorage.removeItem(BACKUP_DISABLED_KEY);
        } else {
          localStorage.setItem(BACKUP_DISABLED_KEY, '1');
        }
        localStorage.setItem('app_spreadsheet_id', cleanSheetId);
        localStorage.setItem('order_sheet_tab', cleanTab);
        localStorage.setItem('apps_script_url', cleanScriptUrl);
      }

      setSheetIdInput(cleanSheetId);
      setSheetTabInput(cleanTab);
      setAppsScriptInput(cleanScriptUrl);
      setIsEditingSheet(!hasSheetBackup);

      onUpdateSpreadsheetId(cleanSheetId);
      if (onUpdateSelectedTab) {
        onUpdateSelectedTab(cleanTab);
      }

      fetch('/api/save-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spreadsheetId: cleanSheetId,
          orderSheetTab: cleanTab,
          appsScriptUrl: cleanScriptUrl,
        }),
      }).catch(() => {});

      setSaveSuccess(true);
      onSyncNow();
      setTimeout(() => {
        setSaveSuccess(false);
        onClose();
      }, 900);
    } finally {
      setIsSaving(false);
    }
  };

  const connectedCount = sites.filter((s) => s.url.trim() && s.key.trim()).length;

  const isLight = theme === 'light';
  const isDarkModeOn = theme === 'dark';

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-fadeIn ${
        isLight ? 'bg-slate-900/50' : 'bg-black/80'
      }`}
    >
      <div
        className={`w-full max-w-md border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] ${
          isLight
            ? 'bg-white border-slate-200 text-slate-800'
            : 'bg-[#121520] border-[#22293d]'
        }`}
      >
        {/* Header */}
        <div
          className={`p-5 border-b flex items-center justify-between ${
            isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#0e111a] border-[#1c2232]'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PlugZap className={`w-5 h-5 shrink-0 ${isLight ? 'text-sky-600' : 'text-emerald-400'}`} />
            <div className="min-w-0">
              <h3 className={`text-base font-bold truncate ${isLight ? 'text-slate-900' : 'text-white'}`}>
                প্লাগইন ও গুগল শিট সেটিংস
              </h3>
              <p className={`text-[11px] ${isLight ? 'text-slate-500' : 'text-gray-400'}`}>
                {connectedCount > 0
                  ? `${connectedCount} টি ওয়েবসাইট সংযুক্ত${isSheetConnected ? ' • গুগল শিট ব্যাকআপ যুক্ত' : ''}`
                  : 'ওয়েবসাইট ও গুগল শিট ব্যাকআপ যুক্ত করুন'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              isLight
                ? 'text-slate-500 hover:text-slate-800 hover:bg-slate-200/70'
                : 'text-gray-400 hover:text-white hover:bg-[#1c2232]'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Appearance / Dark Mode OFF Toggle */}
          {onToggleTheme && (
            <div
              className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                isLight
                  ? 'bg-sky-50/70 border-sky-200'
                  : 'bg-[#171b28] border-[#262f44]'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                    isLight
                      ? 'bg-white text-sky-600 border border-sky-200 shadow-xs'
                      : 'bg-[#0f121a] text-amber-300 border border-[#262f44]'
                  }`}
                >
                  {isDarkModeOn ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                </div>
                <div className="min-w-0">
                  <div className={`font-bold text-xs ${isLight ? 'text-slate-900' : 'text-white'}`}>
                    ডার্ক মোড ({isDarkModeOn ? 'চালু' : 'বন্ধ — হোয়াইট মোড'})
                  </div>
                  <p className={`text-[11px] leading-snug ${isLight ? 'text-slate-600' : 'text-gray-400'}`}>
                    বন্ধ করলে চোখে আরামদায়ক হোয়াইট ও কুল কালার চালু হবে
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={isDarkModeOn}
                onClick={onToggleTheme}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none ${
                  isDarkModeOn ? 'bg-pink-600' : 'bg-slate-300'
                }`}
                title={isDarkModeOn ? 'ডার্ক মোড অফ করুন (হোয়াইট মোড)' : 'ডার্ক মোড অন করুন'}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    isDarkModeOn ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          )}

          {/* Website + Plugin List */}
          <div className="space-y-2.5">
            {sites.map((site, index) => {
              const isConnected = !!site.url.trim() && !!site.key.trim();
              const isEditing = !!editingSiteIds[site.id];
              const isKeyVisible = !!visibleKeys[site.id];
              const displayName = (site.name || '').trim() || `ওয়েবসাইট #${index + 1}`;

              if (isConnected && !isEditing) {
                return (
                  <div
                    key={site.id}
                    className="px-3 py-2 rounded-xl bg-emerald-950/25 border border-emerald-500/35 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                      <span className="text-xs font-bold text-gray-100 truncate">
                        {displayName}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleEditSite(site.id)}
                        className="p-1 rounded-lg text-gray-300 hover:text-emerald-300 hover:bg-emerald-500/15 transition-colors cursor-pointer"
                        title="এডিট করুন"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveSite(site.id)}
                        className="p-1 rounded-lg text-gray-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        title={sites.length > 1 ? 'ওয়েবসাইট মুছুন' : 'তথ্য খালি করুন'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={site.id}
                  onBlur={(e) => {
                    if (isConnected && !e.currentTarget.contains(e.relatedTarget as Node)) {
                      handleCollapseSite(site.id);
                    }
                  }}
                  className="space-y-3 p-3.5 rounded-xl bg-emerald-950/20 border border-emerald-500/30 relative"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold text-[11px]">
                        ওয়েবসাইট #{index + 1}
                      </span>
                      {isConnected && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400 font-semibold">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          সংযুক্ত
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isConnected && (
                        <button
                          type="button"
                          onClick={() => handleCollapseSite(site.id)}
                          className="p-1.5 rounded-lg text-emerald-400 hover:bg-emerald-500/15 transition-colors cursor-pointer"
                          title="সম্পন্ন"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveSite(site.id)}
                        className="p-1.5 rounded-lg text-gray-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        title={sites.length > 1 ? 'ওয়েবসাইট মুছুন' : 'তথ্য খালি করুন'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] text-gray-400 block mb-1">
                      দোকান / ওয়েবসাইটের নাম (ঐচ্ছিক):
                    </label>
                    <input
                      type="text"
                      value={site.name || ''}
                      onChange={(e) => handleUpdateSite(site.id, 'name', e.target.value)}
                      placeholder={`যেমন: My Shop ${index + 1}`}
                      className="w-full bg-[#0f121a] border border-[#262f44] rounded-lg px-3 py-2 text-xs text-gray-200 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] text-gray-400 flex items-center gap-1 mb-1">
                      <Globe className="w-3 h-3 text-emerald-400" />
                      <span>ওয়েবসাইট URL:</span>
                    </label>
                    <input
                      type="text"
                      value={site.url}
                      onChange={(e) => handleUpdateSite(site.id, 'url', e.target.value)}
                      placeholder="https://yourshop.com"
                      className="w-full bg-[#0f121a] border border-[#262f44] rounded-lg px-3 py-2 text-xs font-mono text-emerald-300 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] text-gray-400 flex items-center gap-1 mb-1">
                      <KeyRound className="w-3 h-3 text-emerald-400" />
                      <span>প্লাগইন API Key / লিঙ্ক (X-AIBD-Key):</span>
                    </label>
                    <div className="relative">
                      <input
                        type={isKeyVisible ? 'text' : 'password'}
                        value={site.key}
                        onChange={(e) => handleUpdateSite(site.id, 'key', e.target.value)}
                        placeholder="X-AIBD-Key"
                        className="w-full bg-[#0f121a] border border-[#262f44] rounded-lg pl-3 pr-9 py-2 text-xs font-mono text-emerald-300 focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={() => toggleKeyVisibility(site.id)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-200 cursor-pointer"
                        title={isKeyVisible ? 'লুকান' : 'দেখুন'}
                      >
                        {isKeyVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Plus (+) Button to Add Unlimited Websites & Plugins */}
          <button
            type="button"
            onClick={handleAddSite}
            className={`w-full py-2.5 px-3 rounded-xl border border-dashed font-semibold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-98 ${
              isLight
                ? 'border-sky-300 bg-sky-50/70 hover:bg-sky-100/70 text-sky-700'
                : 'border-emerald-500/50 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300'
            }`}
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>আরও ওয়েবসাইট ও প্লাগইন যোগ করুন</span>
          </button>

          {/* Backup-Only Notice */}
          <div
            className={`px-3 py-2 rounded-xl border text-[11px] flex items-center gap-2 ${
              isLight
                ? 'bg-slate-50 border-slate-200 text-slate-600'
                : 'bg-[#161a26] border-[#232a3d] text-gray-300'
            }`}
          >
            <ShieldCheck className={`w-4 h-4 shrink-0 ${isLight ? 'text-teal-600' : 'text-emerald-400'}`} />
            <span>গুগল শিট শুধুমাত্র ব্যাকআপ সংযোগের জন্য — শিট থেকে অর্ডার রিড/শো বন্ধ রাখা হয়েছে।</span>
          </div>

          {/* Google Sheet Backup Connection Card (auto-collapses slim like connected sites) */}
          {isSheetConnected && !isEditingSheet ? (
            <div
              className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 ${
                isLight
                  ? 'bg-emerald-50/70 border-emerald-200'
                  : 'bg-emerald-950/25 border-emerald-500/35'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                <span className={`text-xs font-bold truncate ${isLight ? 'text-slate-800' : 'text-gray-100'}`}>
                  গুগল শিট ব্যাকআপ (রিড বন্ধ)
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsEditingSheet(true)}
                  className="p-1 rounded-lg text-gray-300 hover:text-emerald-300 hover:bg-emerald-500/15 transition-colors cursor-pointer"
                  title="এডিট করুন"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleClearSheetBackup}
                  className="p-1 rounded-lg text-gray-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                  title="গুগল শিট ব্যাকআপ মুছুন"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div
              onBlur={(e) => {
                if (isSheetConnected && !e.currentTarget.contains(e.relatedTarget as Node)) {
                  setIsEditingSheet(false);
                }
              }}
              className="space-y-3 p-3.5 rounded-xl bg-emerald-950/20 border border-emerald-500/30 relative"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold text-[11px] flex items-center gap-1.5">
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>গুগল শিট ব্যাকআপ</span>
                  </span>
                  {isSheetConnected && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400 font-semibold">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      সংযুক্ত
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {isSheetConnected && (
                    <button
                      type="button"
                      onClick={() => setIsEditingSheet(false)}
                      className="p-1.5 rounded-lg text-emerald-400 hover:bg-emerald-500/15 transition-colors cursor-pointer"
                      title="সম্পন্ন"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleClearSheetBackup}
                    className="p-1.5 rounded-lg text-gray-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                    title="তথ্য খালি করুন"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] text-gray-400 flex items-center gap-1 mb-1">
                  <FileSpreadsheet className="w-3 h-3 text-emerald-400" />
                  <span>গুগল শিট লিঙ্ক বা Spreadsheet ID:</span>
                </label>
                <input
                  type="text"
                  value={sheetIdInput}
                  onChange={(e) => setSheetIdInput(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/... অথবা ID"
                  className="w-full bg-[#0f121a] border border-[#262f44] rounded-lg px-3 py-2 text-xs font-mono text-emerald-300 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="text-[11px] text-gray-400 block mb-1">
                  শিট ট্যাব নাম (Order Tab):
                </label>
                <input
                  type="text"
                  value={sheetTabInput}
                  onChange={(e) => setSheetTabInput(e.target.value)}
                  placeholder="Sheet2"
                  className="w-full bg-[#0f121a] border border-[#262f44] rounded-lg px-3 py-2 text-xs text-gray-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="text-[11px] text-gray-400 flex items-center gap-1 mb-1">
                  <Link2 className="w-3 h-3 text-emerald-400" />
                  <span>Apps Script Web App URL (ব্যাকআপ লিঙ্ক):</span>
                </label>
                <input
                  type="text"
                  value={appsScriptInput}
                  onChange={(e) => setAppsScriptInput(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full bg-[#0f121a] border border-[#262f44] rounded-lg px-3 py-2 text-xs font-mono text-emerald-300 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-emerald-500/20">
                <span className="text-[10px] text-gray-400 truncate">
                  {user ? `গুগল সংযুক্ত: ${user.email || user.displayName || 'Admin'}` : 'ব্যাকআপের জন্য গুগল শিট সংযোগ'}
                </span>
                {user ? (
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="px-2.5 py-1 rounded-lg bg-[#161b28] hover:bg-rose-500/15 border border-[#262f44] text-rose-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <LogOut className="w-3 h-3" />
                    <span>লগআউট</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onSignIn}
                    disabled={isAuthLoading}
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    <LogIn className="w-3 h-3" />
                    <span>{isAuthLoading ? 'যুক্ত হচ্ছে...' : 'গুগল সাইন-ইন'}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {saveSuccess && (
            <div className="p-2.5 rounded-xl bg-emerald-950/40 border border-emerald-500/40 text-emerald-300 text-[11px] flex items-center gap-2 animate-fadeIn">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>সফলভাবে ওয়েবসাইট ও গুগল শিট সেটিংস সেভ করা হয়েছে!</span>
            </div>
          )}

          {/* Sync Trigger & Save Button */}
          <div className="flex flex-wrap items-center justify-between pt-2 border-t border-[#1c2232] gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={onSyncNow}
                disabled={isSyncing || isSaving}
                className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#1b202e] hover:bg-[#252c3f] border border-[#29334a] text-gray-300 font-medium transition-all cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'সিঙ্ক হচ্ছে...' : 'এখনই রিফ্রেশ করুন'}</span>
              </button>

              {onBackupNow && (
                <button
                  type="button"
                  onClick={onBackupNow}
                  disabled={isBackingUp}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-indigo-300 font-semibold text-xs transition-all cursor-pointer disabled:opacity-50"
                  title="ক্যালেন্ডার, প্রোডাক্ট, ওয়েবসাইট ও সেটিংস এখনই Firebase ক্লাউডে সেভ করুন"
                >
                  <ShieldCheck className={`w-3.5 h-3.5 ${isBackingUp ? 'animate-pulse' : ''}`} />
                  <span>{isBackingUp ? 'ব্যাকআপ হচ্ছে...' : 'ক্লাউড ব্যাকআপ সেভ'}</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className={`px-4 py-2 rounded-xl font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                saveSuccess
                  ? 'bg-emerald-600 text-white'
                  : isLight
                  ? 'bg-sky-600 hover:bg-sky-500 text-white shadow-sm'
                  : 'bg-pink-600 hover:bg-pink-500 text-white'
              }`}
            >
              {isSaving ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>সেভ হচ্ছে...</span>
                </>
              ) : saveSuccess ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>সেভ হয়েছে!</span>
                </>
              ) : (
                'সংরক্ষণ করুন'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
