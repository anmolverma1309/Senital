import { useMemo, useState } from "react";
import { Check, Plus, RefreshCw } from "lucide-react";
import type {
  PreCrisisResponseAction,
  ResponseAgency,
  ResponseAgencyMembership,
  ResponseActionStatus,
} from "@/services/response-action-store";

const STATUS_LABELS: Record<ResponseActionStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  blocked: "Blocked",
  completed: "Completed",
  cancelled: "Cancelled",
};

function localTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not recorded"
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZoneName: "short",
      }).format(date);
}

export function ResponseActionLog(props: {
  alertId: string;
  actions: readonly PreCrisisResponseAction[];
  agencies: readonly ResponseAgency[];
  memberships: readonly ResponseAgencyMembership[];
  userId: string;
  busy: boolean;
  onCreate: (input: {
    alertId: string;
    title: string;
    description: string;
    assignedAgencyId: string;
    ownerUserId: string;
  }) => Promise<void>;
  onUpdate: (input: {
    actionId: string;
    title: string;
    description: string;
    ownerUserId: string;
    status: ResponseActionStatus;
  }) => Promise<void>;
  onAcknowledge: (actionId: string) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [agencyId, setAgencyId] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [error, setError] = useState("");
  const ownMemberships = props.memberships.filter(
    (membership) => membership.user_id === props.userId,
  );
  const selectedAgencyId = agencyId || ownMemberships[0]?.agency_id || "";
  const createAgencies = props.agencies.filter((agency) =>
    ownMemberships.some((membership) => membership.agency_id === agency.id),
  );
  const ownersForSelectedAgency = props.memberships.filter(
    (membership) => membership.agency_id === selectedAgencyId,
  );
  const identityNames = useMemo(
    () =>
      new Map(props.memberships.map((membership) => [membership.user_id, membership.display_name])),
    [props.memberships],
  );
  const actions = props.actions.filter((action) => action.alert_id === props.alertId);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      await props.onCreate({
        alertId: props.alertId,
        title,
        description,
        assignedAgencyId: selectedAgencyId,
        ownerUserId: ownerId || ownersForSelectedAgency[0]?.user_id || "",
      });
      setTitle("");
      setDescription("");
      setOwnerId("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create this response action.");
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-cyan-200/10 bg-slate-950/40 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-cyan-100">Shared response actions</h3>
        <span className="text-[10px] text-slate-500">Shared with active pilot agency members</span>
      </div>

      {props.actions.length === 0 && props.agencies.length === 0 && (
        <p className="text-xs leading-5 text-amber-100">
          No active pilot-agency membership is available to this account. An administrator must
          provision membership.
        </p>
      )}
      {actions.length === 0 && props.agencies.length > 0 && (
        <p className="text-xs text-slate-400">
          No response actions have been recorded for this alert.
        </p>
      )}

      {actions.map((action) => {
        const agency = props.agencies.find((item) => item.id === action.assigned_agency_id);
        const ownAgencyMembership = props.memberships.find(
          (membership) =>
            membership.agency_id === action.assigned_agency_id &&
            membership.user_id === props.userId,
        );
        const canManage = Boolean(ownAgencyMembership);
        const canAcknowledge =
          Boolean(ownAgencyMembership) &&
          (action.owner_user_id === props.userId || ownAgencyMembership?.agency_role === "lead");
        return (
          <ActionCard
            key={`${action.id}:${action.updated_at}`}
            action={action}
            agencyName={agency?.name ?? "Pilot agency"}
            identityNames={identityNames}
            owners={props.memberships.filter(
              (item) => item.agency_id === action.assigned_agency_id,
            )}
            canManage={canManage}
            canAcknowledge={canAcknowledge}
            disabled={props.busy}
            onUpdate={props.onUpdate}
            onAcknowledge={props.onAcknowledge}
            onError={setError}
          />
        );
      })}

      {createAgencies.length > 0 && (
        <form
          onSubmit={(event) => void create(event)}
          className="grid gap-2 border-t border-white/10 pt-3"
        >
          <label className="grid gap-1 text-xs text-slate-300">
            Action title
            <input
              required
              maxLength={160}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="rounded-md border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white"
            />
          </label>
          <label className="grid gap-1 text-xs text-slate-300">
            Description
            <textarea
              maxLength={4000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              className="rounded-md border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white"
            />
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-slate-300">
              Assigned agency
              <select
                value={selectedAgencyId}
                onChange={(event) => {
                  setAgencyId(event.target.value);
                  setOwnerId("");
                }}
                className="rounded-md border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white"
              >
                {createAgencies.map((agency) => (
                  <option key={agency.id} value={agency.id}>
                    {agency.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-slate-300">
              Responsible owner
              <select
                required
                value={ownerId || ownersForSelectedAgency[0]?.user_id || ""}
                onChange={(event) => setOwnerId(event.target.value)}
                className="rounded-md border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white"
              >
                {ownersForSelectedAgency.map((owner) => (
                  <option key={owner.user_id} value={owner.user_id}>
                    {owner.display_name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="submit"
            disabled={props.busy || !title.trim() || !ownersForSelectedAgency.length}
            className="inline-flex min-h-9 w-fit items-center gap-2 rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-200/10 disabled:opacity-50"
          >
            {props.busy ? <RefreshCw size={13} className="animate-spin" /> : <Plus size={13} />}{" "}
            Create response action
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-xs text-rose-200">
          {error}
        </p>
      )}
    </section>
  );
}

function ActionCard(props: {
  action: PreCrisisResponseAction;
  agencyName: string;
  identityNames: Map<string, string>;
  owners: readonly ResponseAgencyMembership[];
  canManage: boolean;
  canAcknowledge: boolean;
  disabled: boolean;
  onUpdate: (input: {
    actionId: string;
    title: string;
    description: string;
    ownerUserId: string;
    status: ResponseActionStatus;
  }) => Promise<void>;
  onAcknowledge: (actionId: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { action } = props;
  const [title, setTitle] = useState(action.title);
  const [description, setDescription] = useState(action.description);
  const [ownerId, setOwnerId] = useState(action.owner_user_id);
  const [status, setStatus] = useState<ResponseActionStatus>(action.status);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    props.onError("");
    try {
      await props.onUpdate({
        actionId: action.id,
        title,
        description,
        ownerUserId: ownerId,
        status,
      });
    } catch (cause) {
      props.onError(cause instanceof Error ? cause.message : "Unable to update this action.");
    } finally {
      setSaving(false);
    }
  }

  async function acknowledge() {
    props.onError("");
    try {
      await props.onAcknowledge(action.id);
    } catch (cause) {
      props.onError(cause instanceof Error ? cause.message : "Unable to acknowledge this action.");
    }
  }

  return (
    <article className="space-y-2 rounded-lg border border-white/[0.08] p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h4 className="break-words text-sm font-medium text-slate-100">{action.title}</h4>
          {action.description && (
            <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-slate-400">
              {action.description}
            </p>
          )}
        </div>
        <span className="rounded-full border border-white/10 px-2 py-1 text-[10px] text-cyan-100">
          {STATUS_LABELS[action.status]}
        </span>
      </div>
      <dl className="grid gap-x-4 gap-y-1 text-[10px] text-slate-500 sm:grid-cols-2">
        <div>
          <dt className="inline">Agency: </dt>
          <dd className="inline text-slate-300">{props.agencyName}</dd>
        </div>
        <div>
          <dt className="inline">Owner: </dt>
          <dd className="inline text-slate-300">
            {props.identityNames.get(action.owner_user_id) ?? "Active agency member"}
          </dd>
        </div>
        <div>
          <dt className="inline">Created: </dt>
          <dd className="inline text-slate-300">
            {props.identityNames.get(action.created_by) ?? "Authorized operator"} ·{" "}
            {localTime(action.created_at)}
          </dd>
        </div>
        <div>
          <dt className="inline">Updated: </dt>
          <dd className="inline text-slate-300">
            {props.identityNames.get(action.updated_by) ?? "Authorized operator"} ·{" "}
            {localTime(action.updated_at)}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="inline">Acknowledgement: </dt>
          <dd className="inline text-slate-300">
            {action.acknowledged_by
              ? `${props.identityNames.get(action.acknowledged_by) ?? "Authorized operator"} · ${localTime(action.acknowledged_at ?? "")}`
              : "Not acknowledged"}
          </dd>
        </div>
      </dl>
      {props.canManage && (
        <div className="grid gap-2 border-t border-white/[0.06] pt-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <input
            aria-label="Edit action title"
            maxLength={160}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="min-w-0 rounded-md border border-white/10 bg-slate-900 px-2 py-1.5 text-xs text-white"
          />
          <select
            aria-label="Action status"
            value={status}
            onChange={(event) => setStatus(event.target.value as ResponseActionStatus)}
            className="rounded-md border border-white/10 bg-slate-900 px-2 py-1.5 text-xs text-white"
          >
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="Responsible owner"
            value={ownerId}
            onChange={(event) => setOwnerId(event.target.value)}
            className="rounded-md border border-white/10 bg-slate-900 px-2 py-1.5 text-xs text-white"
          >
            {props.owners.map((owner) => (
              <option key={owner.user_id} value={owner.user_id}>
                {owner.display_name}
              </option>
            ))}
          </select>
          <textarea
            aria-label="Edit action description"
            maxLength={4000}
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            className="rounded-md border border-white/10 bg-slate-900 px-2 py-1.5 text-xs text-white sm:col-span-3"
          />
          <button
            type="button"
            onClick={() => void save()}
            disabled={props.disabled || saving}
            className="inline-flex min-h-8 w-fit items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-slate-200 disabled:opacity-50"
          >
            <Check size={12} /> Save changes
          </button>
        </div>
      )}
      {props.canAcknowledge && !action.acknowledged_at && (
        <button
          type="button"
          onClick={() => void acknowledge()}
          disabled={props.disabled}
          className="rounded-md border border-emerald-200/20 px-2 py-1.5 text-xs text-emerald-100 hover:bg-emerald-200/10 disabled:opacity-50"
        >
          Acknowledge action
        </button>
      )}
    </article>
  );
}
