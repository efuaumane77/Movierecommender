import { useEffect, useMemo, useState } from 'react'
import {
    Heart,
    Check,
    UserPlus,
    SlidersHorizontal,
    RotateCw,
    MessageSquareText,
    Eye,
    Bookmark,
    Film,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import type { AcceptedFollowNotification, MediaLog, Profile } from '../types/database'

export interface IncomingRequest {
    id: string
    requester: Profile
}

export interface NotificationPrefs {
    follows: boolean
    reviews: boolean
    watched: boolean
    saves: boolean
    reels: boolean
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
    follows: true,
    reviews: true,
    watched: true,
    saves: false,
    reels: true,
}

const PREFS_STORAGE_PREFIX = 'cinerate_notif_prefs_'

export function loadNotificationPrefs(userId: string | undefined): NotificationPrefs {
    if (!userId) return DEFAULT_NOTIFICATION_PREFS
    try {
        const raw = localStorage.getItem(`${PREFS_STORAGE_PREFIX}${userId}`)
        if (!raw) return DEFAULT_NOTIFICATION_PREFS
        return { ...DEFAULT_NOTIFICATION_PREFS, ...JSON.parse(raw) } as NotificationPrefs
    } catch {
        return DEFAULT_NOTIFICATION_PREFS
    }
}

interface ReelActivityItem {
    id: string
    kind: 'like' | 'comment'
    user_id: string
    username: string
    tmdb_id: number
    media_type: 'movie' | 'tv'
    comment_text?: string
    rating?: number | null
    created_at: string
}

interface NotificationsPageProps {
    incomingRequests: IncomingRequest[]
    acceptedNotifications: AcceptedFollowNotification[]
    friendLogs: MediaLog[]
    friendIds: Set<string>
    outgoingRequestIds: Set<string>
    onFollowUser: (targetUserId: string) => Promise<void>
    onAcceptRequest: (friendshipId: string) => Promise<void>
    onRefreshData: () => Promise<void>
}

export function NotificationsPage({
                                      incomingRequests,
                                      acceptedNotifications,
                                      friendLogs,
                                      friendIds,
                                      outgoingRequestIds,
                                      onFollowUser,
                                      onAcceptRequest,
                                      onRefreshData,
                                  }: NotificationsPageProps) {
    const { user } = useAuth()
    const [prefs, setPrefs] = useState<NotificationPrefs>(() => loadNotificationPrefs(user?.id))
    const [showFilters, setShowFilters] = useState(false)
    const [pendingActionId, setPendingActionId] = useState<string | null>(null)
    const [refreshing, setRefreshing] = useState(false)
    const [reelActivity, setReelActivity] = useState<ReelActivityItem[]>([])

    useEffect(() => {
        setPrefs(loadNotificationPrefs(user?.id))
    }, [user?.id])

    function togglePref(key: keyof NotificationPrefs) {
        setPrefs((prev) => {
            const next = { ...prev, [key]: !prev[key] }
            if (user?.id) {
                try {
                    localStorage.setItem(`${PREFS_STORAGE_PREFIX}${user.id}`, JSON.stringify(next))
                } catch {
                    // ignore storage errors
                }
            }
            return next
        })
    }

    const friendIdsKey = useMemo(() => Array.from(friendIds).sort().join(','), [friendIds])

    useEffect(() => {
        if (!user) return
        const fSet = new Set(friendIdsKey ? friendIdsKey.split(',') : [])
        if (fSet.size === 0) return

        let cancelled = false

        async function loadReelActivity() {
            const [{ data: likesRows }, { data: commentsRows }] = await Promise.all([
                supabase
                    .from('trailer_likes')
                    .select('id, user_id, tmdb_id, media_type, created_at, profiles(username)')
                    .order('created_at', { ascending: false })
                    .limit(40),
                supabase
                    .from('trailer_comments')
                    .select('id, user_id, tmdb_id, media_type, comment_text, rating, created_at, profiles(username)')
                    .order('created_at', { ascending: false })
                    .limit(40),
            ])

            if (cancelled) return

            const items: ReelActivityItem[] = []
            for (const row of (likesRows as unknown as Array<{
                id: string
                user_id: string
                tmdb_id: number
                media_type: 'movie' | 'tv'
                created_at: string
                profiles?: { username?: string } | null
            }>) ?? []) {
                if (!fSet.has(row.user_id) || row.user_id === user?.id) continue
                items.push({
                    id: `like-${row.id}`,
                    kind: 'like',
                    user_id: row.user_id,
                    username: row.profiles?.username ?? 'friend',
                    tmdb_id: row.tmdb_id,
                    media_type: row.media_type,
                    created_at: row.created_at,
                })
            }

            for (const row of (commentsRows as unknown as Array<{
                id: string
                user_id: string
                tmdb_id: number
                media_type: 'movie' | 'tv'
                comment_text: string
                rating: number | null
                created_at: string
                profiles?: { username?: string } | null
            }>) ?? []) {
                if (!fSet.has(row.user_id) || row.user_id === user?.id) continue
                items.push({
                    id: `comment-${row.id}`,
                    kind: 'comment',
                    user_id: row.user_id,
                    username: row.profiles?.username ?? 'friend',
                    tmdb_id: row.tmdb_id,
                    media_type: row.media_type,
                    comment_text: row.comment_text,
                    rating: row.rating,
                    created_at: row.created_at,
                })
            }

            items.sort(
                (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
            )
            setReelActivity(items.slice(0, 20))
        }

        void loadReelActivity()

        const channel = supabase
            .channel(`notif-reels-${user.id}`)
            .on(
                'postgres_changes',
                { event: 'INSERT', schema: 'public', table: 'trailer_likes' },
                () => {
                    if (!cancelled) void loadReelActivity()
                }
            )
            .on(
                'postgres_changes',
                { event: 'INSERT', schema: 'public', table: 'trailer_comments' },
                () => {
                    if (!cancelled) void loadReelActivity()
                }
            )
            .subscribe()

        return () => {
            cancelled = true
            void supabase.removeChannel(channel)
        }
    }, [user, friendIdsKey])

    async function handleManualRefresh() {
        if (refreshing) return
        setRefreshing(true)
        try {
            await onRefreshData()
        } finally {
            setRefreshing(false)
        }
    }

    async function handleConfirm(id: string) {
        setPendingActionId(id)
        try {
            await onAcceptRequest(id)
        } finally {
            setPendingActionId(null)
        }
    }

    async function handleFollowBack(targetUserId: string) {
        setPendingActionId(targetUserId)
        try {
            await onFollowUser(targetUserId)
        } finally {
            setPendingActionId(null)
        }
    }

    const filteredFriendLogs = useMemo(() => {
        return friendLogs.filter((log) => {
            const hasReview = Boolean(log.review_text && log.review_text.trim().length > 0)
            if (log.status === 'watchlist') return prefs.saves
            if (hasReview && prefs.reviews) return true
            if ((log.status === 'watched' || log.status === 'watching') && prefs.watched) return true
            return false
        })
    }, [friendLogs, prefs.saves, prefs.reviews, prefs.watched])

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                    <h1 className="text-lg font-bold flex items-center gap-2">
                        <Heart className="w-5 h-5 text-[#FF6B4A]" /> Notifications
                    </h1>
                    <p className="text-xs text-zinc-400 mt-0.5">
                        Updates stream in live — customize what shows up below
                    </p>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setShowFilters((v) => !v)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer ${
                            showFilters
                                ? 'bg-[#FF6B4A]/20 border-[#FF6B4A] text-[#FF9F43]'
                                : 'bg-[#18181F] hover:bg-[#22222C] border-white/10 text-zinc-200'
                        }`}
                    >
                        <SlidersHorizontal className="w-3.5 h-3.5" /> Preferences
                    </button>

                    <button
                        type="button"
                        disabled={refreshing}
                        onClick={() => void handleManualRefresh()}
                        className="px-3 py-1.5 rounded-xl bg-[#18181F] hover:bg-[#22222C] border border-white/10 text-xs font-semibold text-zinc-200 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                    >
                        <RotateCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[#FF9F43]' : ''}`} />
                        Refresh
                    </button>
                </div>
            </div>

            {showFilters && (
                <section className="bg-[#18181F] border border-white/15 rounded-2xl p-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                        <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                            Notify Me About
                        </h2>
                        <span className="text-[11px] text-zinc-500">Saved automatically</span>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <button
                            type="button"
                            onClick={() => togglePref('follows')}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer ${
                                prefs.follows
                                    ? 'bg-[#FF6B4A] border-[#FF6B4A] text-white'
                                    : 'bg-[#22222C] border-white/10 text-zinc-400'
                            }`}
                        >
                            <UserPlus className="w-3.5 h-3.5" /> Follows &amp; Requests
                        </button>

                        <button
                            type="button"
                            onClick={() => togglePref('reviews')}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer ${
                                prefs.reviews
                                    ? 'bg-[#FF6B4A] border-[#FF6B4A] text-white'
                                    : 'bg-[#22222C] border-white/10 text-zinc-400'
                            }`}
                        >
                            <MessageSquareText className="w-3.5 h-3.5" /> Reviews
                        </button>

                        <button
                            type="button"
                            onClick={() => togglePref('watched')}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer ${
                                prefs.watched
                                    ? 'bg-[#FF6B4A] border-[#FF6B4A] text-white'
                                    : 'bg-[#22222C] border-white/10 text-zinc-400'
                            }`}
                        >
                            <Eye className="w-3.5 h-3.5" /> Watched / Watching
                        </button>

                        <button
                            type="button"
                            onClick={() => togglePref('saves')}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer ${
                                prefs.saves
                                    ? 'bg-[#FF6B4A] border-[#FF6B4A] text-white'
                                    : 'bg-[#22222C] border-white/10 text-zinc-400'
                            }`}
                        >
                            <Bookmark className="w-3.5 h-3.5" /> Watchlist Saves
                        </button>

                        <button
                            type="button"
                            onClick={() => togglePref('reels')}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer ${
                                prefs.reels
                                    ? 'bg-[#FF6B4A] border-[#FF6B4A] text-white'
                                    : 'bg-[#22222C] border-white/10 text-zinc-400'
                            }`}
                        >
                            <Film className="w-3.5 h-3.5" /> Reel Likes &amp; Comments
                        </button>
                    </div>
                </section>
            )}

            {prefs.follows && (
                <>
                    {/* Incoming Follow Requests */}
                    <section className="bg-[#18181F] border border-white/10 rounded-2xl p-4 space-y-3">
                        <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                            <UserPlus className="w-3.5 h-3.5 text-[#FF9F43]" /> Follow Requests (
                            {incomingRequests.length})
                        </h2>

                        {incomingRequests.length === 0 ? (
                            <p className="text-xs text-zinc-500">No pending follow requests.</p>
                        ) : (
                            <div className="space-y-2">
                                {incomingRequests.map((req) => (
                                    <div
                                        key={req.id}
                                        className="flex items-center justify-between bg-[#22222C] px-3.5 py-2.5 rounded-xl gap-2"
                                    >
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <div className="w-8 h-8 rounded-full bg-[#18181F] flex items-center justify-center text-xs font-bold uppercase text-[#FF6B4A] shrink-0">
                                                {req.requester.username[0]}
                                            </div>
                                            <span className="text-xs font-semibold text-white truncate">
                                                @{req.requester.username}{' '}
                                                <span className="font-normal text-zinc-400">
                                                    requested to follow you
                                                </span>
                                            </span>
                                        </div>

                                        <button
                                            type="button"
                                            disabled={pendingActionId === req.id}
                                            onClick={() => handleConfirm(req.id)}
                                            className="px-3 py-1.5 rounded-lg bg-[#FF6B4A] hover:bg-[#FF9F43] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1 transition cursor-pointer shrink-0"
                                        >
                                            <Check className="w-3.5 h-3.5" />
                                            {pendingActionId === req.id ? 'Confirming...' : 'Confirm'}
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>

                    {/* Accepted Follow Updates & Follow Back */}
                    <section className="bg-[#18181F] border border-white/10 rounded-2xl p-4 space-y-3">
                        <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                            Follow Updates ({acceptedNotifications.length})
                        </h2>

                        {acceptedNotifications.length === 0 ? (
                            <p className="text-xs text-zinc-500">No accepted follow updates yet.</p>
                        ) : (
                            <div className="space-y-2">
                                {acceptedNotifications.map((item) => {
                                    const otherId = item.otherUser.id
                                    const alreadyFollowing = friendIds.has(otherId)
                                    const alreadyRequested = outgoingRequestIds.has(otherId)
                                    const isBusy = pendingActionId === otherId

                                    return (
                                        <div
                                            key={item.id}
                                            className="flex items-center justify-between bg-[#22222C] px-3.5 py-2.5 rounded-xl gap-2"
                                        >
                                            <div className="flex items-center gap-2.5 min-w-0">
                                                <div className="w-8 h-8 rounded-full bg-[#18181F] flex items-center justify-center text-xs font-bold uppercase text-[#FF9F43] shrink-0">
                                                    {item.otherUser.username[0]}
                                                </div>
                                                <span className="text-xs font-semibold text-white truncate">
                                                    @{item.otherUser.username}{' '}
                                                    <span className="font-normal text-zinc-400">
                                                        {item.direction === 'they_accepted_you'
                                                            ? 'accepted your follow request'
                                                            : '— you accepted their follow request'}
                                                    </span>
                                                </span>
                                            </div>

                                            {alreadyFollowing ? (
                                                <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-400 text-[11px] font-semibold flex items-center gap-1 shrink-0">
                                                    <Check className="w-3 h-3" /> Following
                                                </span>
                                            ) : alreadyRequested ? (
                                                <span className="px-2.5 py-1 rounded-lg bg-[#18181F] text-zinc-400 text-[11px] font-semibold shrink-0">
                                                    Requested
                                                </span>
                                            ) : (
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => handleFollowBack(otherId)}
                                                    className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-[#FF6B4A] to-[#FF9F43] hover:opacity-95 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1 transition cursor-pointer shrink-0"
                                                >
                                                    <UserPlus className="w-3.5 h-3.5" />
                                                    {isBusy ? 'Sending...' : 'Follow Back'}
                                                </button>
                                            )}
                                        </div>
                                    )
                                })}
                            </div>
                        )}
                    </section>
                </>
            )}

            {/* Reel Likes & Comments */}
            {prefs.reels && (
                <section className="bg-[#18181F] border border-white/10 rounded-2xl p-4 space-y-3">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                        Reel Activity ({reelActivity.length})
                    </h2>

                    {reelActivity.length === 0 ? (
                        <p className="text-xs text-zinc-500">No recent friend reel activity.</p>
                    ) : (
                        <div className="space-y-2.5">
                            {reelActivity.slice(0, 12).map((act) => (
                                <div
                                    key={act.id}
                                    className="flex items-center justify-between text-xs border-b border-white/5 pb-2.5 last:border-0 last:pb-0"
                                >
                                    <p className="text-zinc-300">
                                        <strong className="text-white">@{act.username}</strong>{' '}
                                        {act.kind === 'like' ? (
                                            <>
                                                liked a{' '}
                                                <span className="text-[#FF9F43]">
                                                    {act.media_type === 'tv' ? 'TV' : 'movie'}
                                                </span>{' '}
                                                trailer
                                            </>
                                        ) : (
                                            <>
                                                reviewed a{' '}
                                                <span className="text-[#FF9F43]">
                                                    {act.media_type === 'tv' ? 'TV' : 'movie'}
                                                </span>{' '}
                                                trailer
                                                {act.comment_text ? `: "${act.comment_text}"` : ''}
                                            </>
                                        )}
                                    </p>
                                    <span className="text-[11px] text-zinc-500 shrink-0 ml-2">
                                        {new Date(act.created_at).toLocaleDateString()}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {/* Recent Friend Activity (Reviews, Watched, Watchlist Saves) */}
            {(prefs.reviews || prefs.watched || prefs.saves) && (
                <section className="bg-[#18181F] border border-white/10 rounded-2xl p-4 space-y-3">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                        Recent Activity ({filteredFriendLogs.length})
                    </h2>

                    {filteredFriendLogs.length === 0 ? (
                        <p className="text-xs text-zinc-500">
                            No matching friend activity for your current preferences.
                        </p>
                    ) : (
                        <div className="space-y-2.5">
                            {filteredFriendLogs.slice(0, 20).map((log) => {
                                const hasReview = Boolean(
                                    log.review_text && log.review_text.trim().length > 0
                                )
                                const verb = hasReview
                                    ? 'reviewed'
                                    : log.status === 'watched'
                                        ? 'finished'
                                        : log.status === 'watching'
                                            ? 'is watching'
                                            : 'saved'

                                return (
                                    <div
                                        key={log.id}
                                        className="flex items-center justify-between text-xs border-b border-white/5 pb-2.5 last:border-0 last:pb-0"
                                    >
                                        <p className="text-zinc-300">
                                            <strong className="text-white">
                                                @{log.profiles?.username ?? 'friend'}
                                            </strong>{' '}
                                            {verb}{' '}
                                            <strong className="text-[#FF9F43]">{log.title}</strong>
                                            {hasReview && log.rating ? ` (${log.rating}/5 ★)` : ''}
                                        </p>
                                        <span className="text-[11px] text-zinc-500 shrink-0 ml-2">
                                            {new Date(log.updated_at).toLocaleDateString()}
                                        </span>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                </section>
            )}
        </div>
    )
}