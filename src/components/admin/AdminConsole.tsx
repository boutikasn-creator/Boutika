import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { AdminSubscriptionsPanel } from './AdminSubscriptionsPanel';
import { streamKimsi, type ChatTurn } from '../../lib/gemini';
import { supabase, isSupabaseConfigured } from '../../lib/supabase';
import { TRIAL_DAYS } from '../../data/plans';
import type { Store } from '../../types';
import {
  LayoutDashboard,
  Bot,
  Store as StoreIcon,
  CreditCard,
  Star,
  MessageSquare,
  ScrollText,
  Settings,
  Send,
  RefreshCw,
  Ban,
  RotateCcw,
  Square
} from 'lucide-react';

/**
 * Console d'administration Boutika (interface exclusive du Super Admin).
 * Elle ne montre que ce qui concerne le fonctionnement de la plateforme : statistiques, Kimsi,
 * boutiques et modération, abonnements, mise en avant, messages, journal et paramètres.
 * Aucun outil technique de développeur, aucune interface vendeur ou acheteur.
 */
type AdminTab = 'overview' | 'kimsi' | 'stores' | 'subscriptions' | 'promotions' | 'messages' | 'audit' | 'settings';

type KMsg = { id: string; role: 'user' | 'model'; content: string; error?: boolean; local?: boolean };

const TABS: { id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'overview', label: 'Vue d’ensemble', icon: LayoutDashboard },
  { id: 'kimsi', label: 'Kimsi', icon: Bot },
  { id: 'stores', label: 'Boutiques & modération', icon: StoreIcon },
  { id: 'subscriptions', label: 'Abonnements', icon: CreditCard },
  { id: 'promotions', label: 'Mise en avant', icon: Star },
  { id: 'messages', label: 'Messages', icon: MessageSquare },
  { id: 'audit', label: 'Journal', icon: ScrollText },
  { id: 'settings', label: 'Paramètres', icon: Settings }
];

const KIMSI_SUGGESTIONS = [
  'Bonjour Kimsi',
  'Où en est la plateforme aujourd’hui ?',
  'Quelles boutiques sont bloquées ?',
  'Quels essais se terminent bientôt ?',
  'Que dois-je traiter en priorité ?'
];

const PREDEFINED_MISSIONS = [
  { title: 'Audit des comptes sans boutique', objective: 'Vérification des comptes vendeurs sans boutique associée.', hours: 2 },
  { title: 'Surveillance des essais de 3 jours expirants', objective: 'Détection des commerçants à relancer pour activation.', hours: 4 },
  { title: 'Contrôle des ruptures de stock vendeurs', objective: 'Alerte sur les articles à moins de 5 unités.', hours: 8 }
];

const Badge: React.FC<{ tone: 'green' | 'amber' | 'red' | 'stone' | 'blue'; children: React.ReactNode }> = ({ tone, children }) => {
  const cls = {
    green: 'bg-emerald-100 text-emerald-800',
    amber: 'bg-amber-100 text-amber-900',
    red: 'bg-red-100 text-red-800',
    stone: 'bg-stone-200 text-stone-700',
    blue: 'bg-blue-100 text-blue-800'
  }[tone];
  return <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${cls}`}>{children}</span>;
};

const StatCard: React.FC<{ label: string; value: React.ReactNode; hint?: string; tone?: string }> = ({ label, value, hint, tone }) => (
  <div className="bg-white rounded-2xl border border-stone-200 shadow-xs p-4">
    <p className="text-[11px] font-bold uppercase tracking-wider text-stone-400">{label}</p>
    <p className={`font-heading font-black text-2xl mt-1 ${tone || 'text-stone-900'}`}>{value}</p>
    {hint && <p className="text-[11px] text-stone-500 mt-0.5">{hint}</p>}
  </div>
);

export const AdminConsole: React.FC = () => {
  const {
    currentUser,
    setCurrentUser,
    stores,
    products,
    orders,
    plans,
    subscriptionRecords,
    contactMessages,
    auditLogs,
    kimsiMissions,
    startKimsiMission,
    stopKimsiMission,
    updateFoundingStore,
    updateVipPromotion,
    updateStoreProfile,
    replyToContactMessage,
    updateMessageStatus,
    checkStoreTrialStatus,
    updateUserPassword,
    formatFCFA,
    showToast
  } = useApp();

  const [tab, setTab] = useState<AdminTab>('overview');

  // Kimsi : discussion en direct
  const [kMessages, setKMessages] = useState<KMsg[]>([
    {
      id: 'welcome',
      role: 'model',
      local: true,
      content: 'Bonjour ! Je suis Kimsi, votre assistante pour piloter Boutika. Posez-moi une question sur les boutiques, les abonnements, les essais ou ce que vous devez traiter.'
    }
  ]);
  const [kInput, setKInput] = useState('');
  const [kBusy, setKBusy] = useState(false);
  const kEndRef = useRef<HTMLDivElement | null>(null);

  // Messages / support
  const [replyText, setReplyText] = useState<Record<string, string>>({});
  const [messageFilter, setMessageFilter] = useState<'tous' | 'nouveau' | 'traite' | 'archive'>('tous');

  // Journal
  const [severityFilter, setSeverityFilter] = useState<'toutes' | 'info' | 'warning' | 'critical'>('toutes');

  // Paramètres
  const [adminName, setAdminName] = useState(currentUser.fullName || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [health, setHealth] = useState<Record<string, any> | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  useEffect(() => {
    kEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [kMessages, tab]);

  useEffect(() => {
    if (tab !== 'settings') return;
    let cancelled = false;
    setHealth(null);
    setHealthError(null);
    fetch('/api/health/details')
      .then(async (r) => {
        const d = await r.json();
        if (cancelled) return;
        if (r.ok) setHealth(d);
        else setHealthError(d?.message || 'Information indisponible.');
      })
      .catch(() => {
        if (!cancelled) setHealthError('Serveur injoignable.');
      });
    return () => {
      cancelled = true;
    };
  }, [tab]);

  if (currentUser.role !== 'super_admin') return null;

  /* ------------------------------ Statistiques ----------------------------- */
  let paidStores = 0;
  let trialStores = 0;
  let blockedStores = 0;
  const soonEnding: { store: Store; days: number }[] = [];
  stores.forEach((s) => {
    const st = checkStoreTrialStatus(s);
    if (st.isPaid) paidStores++;
    else if (!st.isExpired) {
      trialStores++;
      if (st.daysRemaining <= 1) soonEnding.push({ store: s, days: st.daysRemaining });
    } else blockedStores++;
  });
  const planCount = (id: string) => stores.filter((s) => (s.planId === 'decouverte' ? 'standard' : s.planId) === id).length;
  const subscriptionRevenue = subscriptionRecords
    .filter((r) => r.status === 'active' && r.amount > 0)
    .reduce((sum, r) => sum + r.amount, 0);
  const pendingRequests = subscriptionRecords.filter((r) => r.status === 'en_attente_validation').length;
  const newTickets = contactMessages.filter((m) => m.status === 'nouveau').length;
  const storesGmv = orders.filter((o) => o.status !== 'annulee').reduce((sum, o) => sum + o.total, 0);

  /* --------------------------------- Kimsi --------------------------------- */
  const sendKimsi = async (text: string) => {
    const clean = text.trim();
    if (!clean || kBusy) return;
    setKInput('');

    const userMsg: KMsg = { id: `u-${Date.now()}`, role: 'user', content: clean };
    const replyId = `a-${Date.now()}`;
    const next = [...kMessages, userMsg];
    setKMessages([...next, { id: replyId, role: 'model', content: '' }]);
    setKBusy(true);

    const history: ChatTurn[] = next
      .filter((m) => !m.local && !m.error)
      .map((m) => ({ role: m.role, content: m.content }));

    const res = await streamKimsi(history, (partial) => {
      setKMessages((prev) => prev.map((m) => (m.id === replyId ? { ...m, content: partial } : m)));
    });

    setKMessages((prev) =>
      prev.map((m) => {
        if (m.id !== replyId) return m;
        if (res.ok) return { ...m, content: res.text };
        const prefix = res.text ? `${res.text}\n\n` : '';
        return { ...m, content: `${prefix}⚠️ ${res.error || 'Une erreur est survenue.'}`, error: true };
      })
    );
    setKBusy(false);
  };

  /* ------------------------------- Modération ------------------------------ */
  const handleSuspend = (store: Store) => {
    const reason = window.prompt(`Motif de la suspension de « ${store.name} » (conservé dans le journal) :`, '');
    if (reason === null) return;
    updateStoreProfile(store.id, {
      status: 'suspendue',
      suspensionReason: reason.trim() || 'Suspendue par l’administration'
    });
  };

  const handleReactivate = (store: Store) => {
    if (!window.confirm(`Réactiver la boutique « ${store.name} » ?`)) return;
    updateStoreProfile(store.id, { status: 'active', suspensionReason: '' });
  };

  /* ------------------------------ Mise en avant ---------------------------- */
  const usedFoundingRanks = new Set(stores.filter((s) => s.isFoundingStore).map((s) => s.foundingOrder || 0));
  const nextFoundingRank = [1, 2, 3, 4, 5].find((r) => !usedFoundingRanks.has(r)) || 5;
  const foundingCount = stores.filter((s) => s.isFoundingStore).length;

  /* ------------------------------- Paramètres ------------------------------ */
  const handleSaveName = async () => {
    const name = adminName.trim();
    if (!name) {
      showToast('Le nom ne peut pas être vide.');
      return;
    }
    if (!supabase || !isSupabaseConfigured) {
      showToast('Supabase n’est pas configuré.');
      return;
    }
    const { error } = await supabase.from('profiles').update({ full_name: name }).eq('id', currentUser.id);
    if (error) {
      showToast(`Modification refusée : ${error.message}`);
      return;
    }
    setCurrentUser({ ...currentUser, fullName: name });
    showToast('Nom enregistré.');
  };

  const handleChangePassword = async () => {
    if (newPassword.length < 8) {
      showToast('Le mot de passe doit comporter au moins 8 caractères.');
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast('Les deux mots de passe ne correspondent pas.');
      return;
    }
    const res = await updateUserPassword(newPassword);
    showToast(res.message);
    if (res.success) {
      setNewPassword('');
      setConfirmPassword('');
    }
  };

  const serviceRows: { label: string; ok: boolean; help: string }[] = health
    ? [
        { label: 'Accès du serveur à la base de données', ok: Boolean(health.serviceRoleConfigured), help: 'Clé SUPABASE_SERVICE_ROLE_KEY' },
        { label: 'Assistants IA (Kimsi et assistant VIP)', ok: Boolean(health.geminiConfigured), help: 'Clé GEMINI_API_KEY' },
        { label: 'Rappels de fin d’essai par e-mail', ok: Boolean(health.emailRemindersConfigured), help: 'RESEND_API_KEY et MAIL_FROM' },
        { label: 'Rappels de fin d’essai par WhatsApp', ok: Boolean(health.whatsappRemindersConfigured), help: 'Clés WhatsApp Cloud API et modèle de message' },
        { label: 'Paiement Wave (confirmation automatique)', ok: Boolean(health.waveWebhookConfigured), help: 'WAVE_WEBHOOK_SECRET' },
        { label: 'Paiement Orange Money (confirmation automatique)', ok: Boolean(health.orangeMoneyConfigured), help: 'ORANGE_MONEY_MERCHANT_KEY' }
      ]
    : [];

  const sortedMessages = [...contactMessages]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .filter((m) => messageFilter === 'tous' || m.status === messageFilter);
  const filteredLogs = auditLogs.filter((l) => severityFilter === 'toutes' || l.severity === severityFilter).slice(0, 150);

  return (
    <div className="bg-stone-100 min-h-screen pb-16">
      {/* Onglets */}
      <div className="bg-white border-b border-stone-200 sticky top-14 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center gap-1 overflow-x-auto">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            const count =
              t.id === 'subscriptions' ? pendingRequests : t.id === 'messages' ? newTickets : 0;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-2 py-3 px-3.5 text-xs font-bold border-b-2 whitespace-nowrap transition-all ${
                  active ? 'border-amber-600 text-amber-700 bg-amber-50/40' : 'border-transparent text-stone-600 hover:text-stone-900 hover:bg-stone-50'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{t.label}</span>
                {count > 0 && (
                  <span className="text-[10px] font-black bg-amber-500 text-stone-950 px-1.5 rounded-full">{count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6">
        {/* ---------------------------- VUE D'ENSEMBLE ---------------------------- */}
        {tab === 'overview' && (
          <div className="space-y-6">
            <div>
              <h1 className="font-heading font-black text-2xl text-stone-900">Vue d’ensemble de la plateforme</h1>
              <p className="text-xs text-stone-500">Chiffres réels lus dans la base de données.</p>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <StatCard label="Boutiques" value={stores.length} hint={`${stores.filter((s) => s.status === 'active').length} active(s)`} />
              <StatCard label="Abonnées actives" value={paidStores} tone="text-emerald-700" />
              <StatCard label="En essai gratuit" value={trialStores} tone="text-amber-700" hint={`${TRIAL_DAYS} jours par vendeur`} />
              <StatCard label="Bloquées" value={blockedStores} tone={blockedStores > 0 ? 'text-red-700' : undefined} hint="essai terminé, sans abonnement" />
              <StatCard label="Revenus d’abonnements" value={formatFCFA(subscriptionRevenue)} hint="abonnements activés" />
              <StatCard label="Demandes à valider" value={pendingRequests} tone={pendingRequests > 0 ? 'text-amber-700' : undefined} />
              <StatCard label="Messages nouveaux" value={newTickets} tone={newTickets > 0 ? 'text-amber-700' : undefined} />
              <StatCard label="Produits en ligne" value={products.length} hint={`${orders.length} commande(s), ${formatFCFA(storesGmv)}`} />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3">
                <p className="font-bold text-sm text-stone-900">Répartition par formule</p>
                {plans.map((p) => {
                  const n = planCount(p.id);
                  const pct = stores.length ? Math.round((n / stores.length) * 100) : 0;
                  return (
                    <div key={p.id} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-stone-700">{p.name} ({formatFCFA(p.priceMonthly)})</span>
                        <span className="text-stone-500">{n} boutique(s)</span>
                      </div>
                      <div className="h-2 bg-stone-100 rounded-full overflow-hidden">
                        <div className="h-full bg-amber-500 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-2">
                <p className="font-bold text-sm text-stone-900">Essais qui se terminent dans 24 h</p>
                {soonEnding.length === 0 ? (
                  <p className="text-xs text-stone-500">Aucun essai ne se termine dans les prochaines 24 heures.</p>
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {soonEnding.map(({ store }) => (
                      <li key={store.id} className="flex justify-between">
                        <span className="font-semibold text-stone-800">{store.name}</span>
                        <span className="text-stone-500">{store.city}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-2">
                <p className="font-bold text-sm text-stone-900">Dernières boutiques</p>
                {stores.length === 0 ? (
                  <p className="text-xs text-stone-500">Aucune boutique pour le moment.</p>
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {stores.slice(0, 5).map((s) => (
                      <li key={s.id} className="flex justify-between gap-2">
                        <span className="font-semibold text-stone-800 truncate">{s.name}</span>
                        <span className="text-stone-500 whitespace-nowrap">{new Date(s.createdAt).toLocaleDateString('fr-FR')}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-2">
              <p className="font-bold text-sm text-stone-900">Derniers événements</p>
              {auditLogs.length === 0 ? (
                <p className="text-xs text-stone-500">Aucun événement enregistré.</p>
              ) : (
                <ul className="divide-y divide-stone-100 text-xs">
                  {auditLogs.slice(0, 6).map((l) => (
                    <li key={l.id} className="py-2 flex justify-between gap-3">
                      <span className="text-stone-700"><strong>{l.action}</strong> — {l.details}</span>
                      <span className="text-stone-400 whitespace-nowrap">{new Date(l.timestamp).toLocaleString('fr-FR')}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* --------------------------------- KIMSI -------------------------------- */}
        {tab === 'kimsi' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 bg-white rounded-2xl border border-stone-200 flex flex-col h-[34rem] overflow-hidden">
              <div className="px-4 py-3 border-b border-stone-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-amber-500 to-orange-500 text-white flex items-center justify-center">
                    <Bot className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="font-bold text-sm text-stone-900 leading-tight">Kimsi</p>
                    <p className="text-[10px] text-stone-500 leading-tight">Votre assistante de gestion</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setKMessages((prev) => prev.filter((m) => m.local))}
                  disabled={kBusy}
                  className="text-[11px] font-bold text-stone-500 hover:text-stone-900 disabled:opacity-50"
                >
                  Nouvelle conversation
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-stone-50 text-sm">
                {kMessages.map((m) => {
                  if (m.role === 'model' && !m.content && kBusy) {
                    return (
                      <div key={m.id} className="flex justify-start">
                        <div className="px-3.5 py-2 rounded-2xl bg-white border border-stone-200 text-stone-500 flex items-center gap-2 text-xs">
                          <RefreshCw className="w-3 h-3 animate-spin" />
                          <span>Kimsi réfléchit...</span>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[85%] px-3.5 py-2.5 rounded-2xl whitespace-pre-wrap leading-relaxed ${
                          m.role === 'user'
                            ? 'bg-stone-900 text-white rounded-br-sm'
                            : m.error
                            ? 'bg-red-50 text-red-800 border border-red-200 rounded-bl-sm'
                            : 'bg-white text-stone-800 border border-stone-200 rounded-bl-sm'
                        }`}
                      >
                        {m.content}
                      </div>
                    </div>
                  );
                })}
                <div ref={kEndRef} />
              </div>

              {kMessages.length <= 1 && (
                <div className="px-4 py-2 border-t border-stone-100 bg-white flex flex-wrap gap-1.5">
                  {KIMSI_SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => sendKimsi(s)}
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendKimsi(kInput);
                }}
                className="p-3 border-t border-stone-200 bg-white flex items-center gap-2"
              >
                <input
                  type="text"
                  value={kInput}
                  onChange={(e) => setKInput(e.target.value)}
                  maxLength={1000}
                  placeholder="Écrivez à Kimsi..."
                  className="flex-1 px-3.5 py-2.5 text-sm border border-stone-300 rounded-xl outline-none focus:ring-2 focus:ring-amber-500"
                />
                <button
                  type="submit"
                  disabled={kBusy || !kInput.trim()}
                  className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-bold text-sm flex items-center gap-2"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Envoyer</span>
                </button>
              </form>
            </div>

            {/* Missions de surveillance */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-4 h-fit">
              <div>
                <p className="font-bold text-sm text-stone-900">Missions de surveillance</p>
                <p className="text-[11px] text-stone-500 leading-relaxed">
                  Des audits automatiques pour une durée limitée. Ils consignent leurs constats dans le journal : ils ne modifient rien.
                </p>
              </div>
              <div className="space-y-2">
                {PREDEFINED_MISSIONS.map((m) => (
                  <button
                    key={m.title}
                    type="button"
                    onClick={() => startKimsiMission(m.title, m.objective, m.hours)}
                    className="w-full text-left px-3 py-2.5 rounded-xl border border-stone-200 hover:bg-stone-50"
                  >
                    <p className="text-xs font-bold text-stone-900">{m.title}</p>
                    <p className="text-[11px] text-stone-500">{m.objective} ({m.hours} h)</p>
                  </button>
                ))}
              </div>

              <div className="space-y-2 pt-2 border-t border-stone-100">
                <p className="text-[11px] font-bold uppercase tracking-wider text-stone-400">
                  Missions ({kimsiMissions.length})
                </p>
                {kimsiMissions.length === 0 ? (
                  <p className="text-[11px] text-stone-500">Aucune mission pour le moment.</p>
                ) : (
                  kimsiMissions.slice(0, 6).map((m) => (
                    <div key={m.id} className="rounded-xl border border-stone-200 p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-stone-900 truncate">{m.title}</p>
                        <Badge tone={m.status === 'active' ? 'green' : 'stone'}>{m.status === 'active' ? 'En cours' : 'Terminée'}</Badge>
                      </div>
                      {m.logs.length > 0 && (
                        <p className="text-[11px] text-stone-500 line-clamp-2">{m.logs[m.logs.length - 1].details}</p>
                      )}
                      {m.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => stopKimsiMission(m.id)}
                          className="text-[11px] font-bold text-red-700 hover:underline flex items-center gap-1"
                        >
                          <Square className="w-3 h-3" />
                          <span>Arrêter</span>
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* ------------------------- BOUTIQUES & MODÉRATION ----------------------- */}
        {tab === 'stores' && (
          <div className="space-y-4">
            <div>
              <h1 className="font-heading font-black text-2xl text-stone-900">Boutiques & modération</h1>
              <p className="text-xs text-stone-500">
                Une boutique suspendue n'est plus visible du public, et son propriétaire ne peut plus la réactiver lui-même.
              </p>
            </div>

            {stores.length === 0 ? (
              <div className="bg-white rounded-2xl border border-dashed border-stone-300 p-10 text-center text-sm text-stone-500">
                Aucune boutique pour le moment.
              </div>
            ) : (
              <div className="bg-white rounded-2xl border border-stone-200 overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-stone-50 text-stone-500 uppercase tracking-wider">
                    <tr>
                      <th className="py-3 px-4">Boutique</th>
                      <th className="py-3 px-4">Ville / type</th>
                      <th className="py-3 px-4">Formule</th>
                      <th className="py-3 px-4">Accès</th>
                      <th className="py-3 px-4">Produits</th>
                      <th className="py-3 px-4">Commandes</th>
                      <th className="py-3 px-4">Statut</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 text-stone-700">
                    {stores.map((s) => {
                      const st = checkStoreTrialStatus(s);
                      const planKey = s.planId === 'decouverte' ? 'standard' : s.planId;
                      return (
                        <tr key={s.id}>
                          <td className="py-3 px-4">
                            <p className="font-bold text-stone-900">{s.name}</p>
                            <p className="text-[11px] text-stone-400 font-mono">/{s.slug}</p>
                          </td>
                          <td className="py-3 px-4">
                            {s.city || '-'}
                            <p className="text-[11px] text-stone-400">{s.businessType || 'type non précisé'}</p>
                          </td>
                          <td className="py-3 px-4 font-semibold uppercase">{planKey}</td>
                          <td className="py-3 px-4">
                            {st.isPaid ? <Badge tone="green">Abonnée</Badge> : !st.isExpired ? <Badge tone="amber">Essai {st.daysRemaining} j</Badge> : <Badge tone="red">Bloquée</Badge>}
                          </td>
                          <td className="py-3 px-4">{products.filter((p) => p.storeId === s.id).length}</td>
                          <td className="py-3 px-4">{orders.filter((o) => o.storeId === s.id).length}</td>
                          <td className="py-3 px-4">
                            {s.status === 'active' ? <Badge tone="green">Active</Badge> : <Badge tone="red">Suspendue</Badge>}
                            {s.status !== 'active' && s.suspensionReason && (
                              <p className="text-[11px] text-stone-400 mt-0.5 max-w-[160px]">{s.suspensionReason}</p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {s.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => handleSuspend(s)}
                                className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-800 font-bold rounded-lg inline-flex items-center gap-1"
                              >
                                <Ban className="w-3 h-3" />
                                <span>Suspendre</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleReactivate(s)}
                                className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold rounded-lg inline-flex items-center gap-1"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Réactiver</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ------------------------------ ABONNEMENTS ----------------------------- */}
        {tab === 'subscriptions' && (
          <div className="space-y-4">
            <div>
              <h1 className="font-heading font-black text-2xl text-stone-900">Abonnements & essais</h1>
              <p className="text-xs text-stone-500">
                Validez les demandes d'activation après réception du paiement, changez une formule ou rouvrez un essai.
              </p>
            </div>
            <div className="rounded-2xl overflow-hidden border border-stone-200">
              <AdminSubscriptionsPanel />
            </div>

            <div className="bg-white rounded-2xl border border-stone-200 overflow-x-auto">
              <p className="px-4 pt-4 font-bold text-sm text-stone-900">Historique des abonnements</p>
              {subscriptionRecords.length === 0 ? (
                <p className="p-4 text-xs text-stone-500">Aucun abonnement enregistré.</p>
              ) : (
                <table className="w-full text-xs text-left mt-2">
                  <thead className="bg-stone-50 text-stone-500 uppercase tracking-wider">
                    <tr>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Boutique</th>
                      <th className="py-2.5 px-4">Formule</th>
                      <th className="py-2.5 px-4">Montant</th>
                      <th className="py-2.5 px-4">Moyen</th>
                      <th className="py-2.5 px-4">Statut</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 text-stone-700">
                    {subscriptionRecords.slice(0, 60).map((r) => (
                      <tr key={r.id}>
                        <td className="py-2.5 px-4">{new Date(r.createdAt).toLocaleDateString('fr-FR')}</td>
                        <td className="py-2.5 px-4 font-semibold">{r.storeName}</td>
                        <td className="py-2.5 px-4">{r.planName}</td>
                        <td className="py-2.5 px-4">{formatFCFA(r.amount)}</td>
                        <td className="py-2.5 px-4">{r.paymentGateway}</td>
                        <td className="py-2.5 px-4">
                          {r.status === 'active' ? <Badge tone="green">Active</Badge> : r.status === 'en_attente_validation' ? <Badge tone="amber">En attente</Badge> : <Badge tone="stone">Expirée / refusée</Badge>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* ----------------------------- MISE EN AVANT ---------------------------- */}
        {tab === 'promotions' && (
          <div className="space-y-6">
            <div>
              <h1 className="font-heading font-black text-2xl text-stone-900">Mise en avant</h1>
              <p className="text-xs text-stone-500">
                Ces boutiques s'affichent en premier dans la Marketplace des acheteurs.
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <p className="font-bold text-sm text-stone-900">Boutiques fondatrices (les 5 premières)</p>
                <Badge tone={foundingCount > 5 ? 'red' : 'blue'}>{foundingCount} / 5</Badge>
              </div>
              {stores.length === 0 ? (
                <p className="text-xs text-stone-500">Aucune boutique.</p>
              ) : (
                <div className="divide-y divide-stone-100">
                  {stores.map((s) => (
                    <div key={s.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <label className="flex items-center gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(s.isFoundingStore)}
                          onChange={(e) => updateFoundingStore(s.id, e.target.checked, s.foundingOrder || nextFoundingRank)}
                          className="w-4 h-4 text-amber-600 rounded"
                        />
                        <span className="font-semibold text-stone-800">{s.name}</span>
                      </label>
                      <select
                        value={s.foundingOrder || ''}
                        disabled={!s.isFoundingStore}
                        onChange={(e) => updateFoundingStore(s.id, true, Number(e.target.value))}
                        className="border border-stone-300 rounded-lg px-2 py-1 bg-white disabled:opacity-40"
                      >
                        <option value="">Rang</option>
                        {[1, 2, 3, 4, 5].map((r) => (
                          <option key={r} value={r}>#{r}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3">
              <p className="font-bold text-sm text-stone-900">Boutiques VIP à l'affiche</p>
              <p className="text-[11px] text-stone-500">Seules les boutiques de la formule VIP peuvent être mises à l'affiche.</p>
              {stores.filter((s) => s.planId === 'vip' || s.planId === 'business').length === 0 ? (
                <p className="text-xs text-stone-500">Aucune boutique VIP pour le moment.</p>
              ) : (
                <div className="divide-y divide-stone-100">
                  {stores
                    .filter((s) => s.planId === 'vip' || s.planId === 'business')
                    .map((s) => (
                      <div key={s.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                        <label className="flex items-center gap-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(s.isVipPromoted)}
                            onChange={(e) => updateVipPromotion(s.id, e.target.checked, s.vipPromotionOrder || 1)}
                            className="w-4 h-4 text-amber-600 rounded"
                          />
                          <span className="font-semibold text-stone-800">{s.name}</span>
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={99}
                          value={s.vipPromotionOrder || 1}
                          disabled={!s.isVipPromoted}
                          onChange={(e) => updateVipPromotion(s.id, true, Math.max(1, Number(e.target.value) || 1))}
                          className="w-16 border border-stone-300 rounded-lg px-2 py-1 disabled:opacity-40"
                          title="Ordre d'affichage"
                        />
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* -------------------------------- MESSAGES ------------------------------- */}
        {tab === 'messages' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h1 className="font-heading font-black text-2xl text-stone-900">Messages & assistance</h1>
                <p className="text-xs text-stone-500">Demandes envoyées par les vendeurs et les visiteurs.</p>
              </div>
              <select
                value={messageFilter}
                onChange={(e) => setMessageFilter(e.target.value as typeof messageFilter)}
                className="border border-stone-300 rounded-lg px-3 py-2 text-xs bg-white font-semibold"
              >
                <option value="tous">Tous les messages</option>
                <option value="nouveau">Nouveaux</option>
                <option value="traite">Traités</option>
                <option value="archive">Archivés</option>
              </select>
            </div>

            {sortedMessages.length === 0 ? (
              <div className="bg-white rounded-2xl border border-dashed border-stone-300 p-10 text-center text-sm text-stone-500">
                Aucun message dans cette catégorie.
              </div>
            ) : (
              <div className="space-y-3">
                {sortedMessages.map((m) => (
                  <div key={m.id} className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3 text-xs">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <p className="font-bold text-sm text-stone-900">{m.subject}</p>
                        <p className="text-stone-500">
                          {m.senderName} • {m.senderEmail || 'e-mail non renseigné'} • {m.senderPhone || 'téléphone non renseigné'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-stone-400">{new Date(m.createdAt).toLocaleString('fr-FR')}</span>
                        {m.status === 'nouveau' ? <Badge tone="amber">Nouveau</Badge> : m.status === 'traite' ? <Badge tone="green">Traité</Badge> : <Badge tone="stone">Archivé</Badge>}
                      </div>
                    </div>

                    <p className="text-stone-700 whitespace-pre-wrap leading-relaxed bg-stone-50 border border-stone-200 rounded-xl p-3">{m.message}</p>

                    {m.adminReply && (
                      <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                        <p className="font-bold text-emerald-900 mb-0.5">Votre réponse</p>
                        <p className="text-emerald-800 whitespace-pre-wrap">{m.adminReply}</p>
                      </div>
                    )}

                    {m.status !== 'archive' && (
                      <div className="space-y-2">
                        <textarea
                          rows={2}
                          value={replyText[m.id] || ''}
                          onChange={(e) => setReplyText((prev) => ({ ...prev, [m.id]: e.target.value }))}
                          placeholder={m.adminReply ? 'Ajouter une nouvelle réponse...' : 'Écrire une réponse...'}
                          className="w-full p-2.5 border border-stone-300 rounded-xl outline-none focus:ring-1 focus:ring-amber-500 resize-none"
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const text = (replyText[m.id] || '').trim();
                              if (!text) return;
                              replyToContactMessage(m.id, text);
                              setReplyText((prev) => ({ ...prev, [m.id]: '' }));
                            }}
                            className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg"
                          >
                            Envoyer la réponse
                          </button>
                          {m.status === 'nouveau' && (
                            <button type="button" onClick={() => updateMessageStatus(m.id, 'traite')} className="px-3.5 py-1.5 bg-stone-100 hover:bg-stone-200 font-bold rounded-lg">
                              Marquer traité
                            </button>
                          )}
                          <button type="button" onClick={() => updateMessageStatus(m.id, 'archive')} className="px-3.5 py-1.5 bg-stone-100 hover:bg-stone-200 font-bold rounded-lg">
                            Archiver
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* --------------------------------- JOURNAL ------------------------------- */}
        {tab === 'audit' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h1 className="font-heading font-black text-2xl text-stone-900">Journal d'activité</h1>
                <p className="text-xs text-stone-500">Les 150 derniers événements (connexions, abonnements, modération...).</p>
              </div>
              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value as typeof severityFilter)}
                className="border border-stone-300 rounded-lg px-3 py-2 text-xs bg-white font-semibold"
              >
                <option value="toutes">Toutes les gravités</option>
                <option value="info">Information</option>
                <option value="warning">Attention</option>
                <option value="critical">Critique</option>
              </select>
            </div>

            <div className="bg-white rounded-2xl border border-stone-200 overflow-x-auto">
              {filteredLogs.length === 0 ? (
                <p className="p-6 text-xs text-stone-500">Aucun événement.</p>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="bg-stone-50 text-stone-500 uppercase tracking-wider">
                    <tr>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Gravité</th>
                      <th className="py-2.5 px-4">Action</th>
                      <th className="py-2.5 px-4">Détails</th>
                      <th className="py-2.5 px-4">Auteur</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 text-stone-700">
                    {filteredLogs.map((l) => (
                      <tr key={l.id}>
                        <td className="py-2.5 px-4 whitespace-nowrap">{new Date(l.timestamp).toLocaleString('fr-FR')}</td>
                        <td className="py-2.5 px-4">
                          <Badge tone={l.severity === 'critical' ? 'red' : l.severity === 'warning' ? 'amber' : 'stone'}>{l.severity}</Badge>
                        </td>
                        <td className="py-2.5 px-4 font-mono font-semibold">{l.action}</td>
                        <td className="py-2.5 px-4 max-w-md">{l.details}</td>
                        <td className="py-2.5 px-4 text-stone-500">{l.actorEmail || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* -------------------------------- PARAMÈTRES ----------------------------- */}
        {tab === 'settings' && (
          <div className="space-y-6 max-w-3xl">
            <h1 className="font-heading font-black text-2xl text-stone-900">Paramètres</h1>

            {/* Compte administrateur */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-4">
              <p className="font-bold text-sm text-stone-900">Mon compte administrateur</p>
              <div className="space-y-1.5 text-xs">
                <label className="block font-bold text-stone-700 uppercase tracking-wider">Nom affiché</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={adminName}
                    onChange={(e) => setAdminName(e.target.value)}
                    className="flex-1 p-2.5 border border-stone-300 rounded-xl outline-none focus:ring-1 focus:ring-amber-500"
                  />
                  <button type="button" onClick={handleSaveName} className="px-4 py-2.5 bg-stone-900 hover:bg-stone-800 text-white font-bold rounded-xl">
                    Enregistrer
                  </button>
                </div>
                <p className="text-stone-400">Adresse de connexion : {currentUser.email}</p>
              </div>

              <div className="space-y-1.5 text-xs pt-2 border-t border-stone-100">
                <label className="block font-bold text-stone-700 uppercase tracking-wider">Changer le mot de passe</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Nouveau mot de passe (8 caractères min.)"
                    className="p-2.5 border border-stone-300 rounded-xl outline-none focus:ring-1 focus:ring-amber-500"
                  />
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirmer le mot de passe"
                    className="p-2.5 border border-stone-300 rounded-xl outline-none focus:ring-1 focus:ring-amber-500"
                  />
                </div>
                <button type="button" onClick={handleChangePassword} className="px-4 py-2.5 bg-stone-900 hover:bg-stone-800 text-white font-bold rounded-xl">
                  Modifier le mot de passe
                </button>
              </div>
            </div>

            {/* Formules */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3">
              <p className="font-bold text-sm text-stone-900">Formules en vigueur</p>
              <p className="text-[11px] text-stone-500">
                Essai gratuit : {TRIAL_DAYS} jours, une seule fois par vendeur. Les tarifs se modifient dans le code de la plateforme (src/data/plans.ts).
              </p>
              <div className="divide-y divide-stone-100 text-xs">
                {plans.map((p) => (
                  <div key={p.id} className="py-2 flex justify-between">
                    <span className="font-semibold text-stone-800">{p.name} — {p.maxProducts} produits</span>
                    <span className="text-stone-600">{formatFCFA(p.priceMonthly)} / mois</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Services */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3">
              <p className="font-bold text-sm text-stone-900">Services connectés</p>
              {healthError ? (
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{healthError}</p>
              ) : !health ? (
                <p className="text-xs text-stone-500 flex items-center gap-2">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span>Vérification...</span>
                </p>
              ) : (
                <div className="divide-y divide-stone-100 text-xs">
                  {serviceRows.map((r) => (
                    <div key={r.label} className="py-2.5 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-semibold text-stone-800">{r.label}</p>
                        <p className="text-[11px] text-stone-400">{r.help}</p>
                      </div>
                      {r.ok ? <Badge tone="green">Actif</Badge> : <Badge tone="stone">Non configuré</Badge>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
