import {
  ArrowDownUp,
  CircleCheck,
  Globe,
  Keyboard,
  MousePointer2,
  Route,
  TriangleAlert,
} from "lucide-react";
import { Field, FieldLabel } from "@relay/ui-react/components/field";
import { Input } from "@relay/ui-react/components/input";
import {
  desktopKeys,
  desktopLocatorKinds,
  desktopStepSchema,
  type DesktopStep,
  type MacTest,
} from "@relay/protocol";
import { SelectField } from "../components/filter-select";

export type Draft = DesktopStep | { kind: "gap" };
type Control = MacTest["role"];
const labels: Record<Control, string> = {
  id: "Test ID",
  button: "Button",
  textbox: "Text field",
  checkbox: "Checkbox",
  menuitem: "Menu item",
  combobox: "Combo box",
  link: "Link",
  radio: "Radio button",
  heading: "Heading",
  text: "Text",
  group: "Group",
};
const controls = desktopLocatorKinds.map((value) => ({ value, label: labels[value] }));

type ReviewIssue = { field: string; message: string };
export function reviewIssue(step: Draft, next?: Draft): ReviewIssue | undefined {
  if (step.kind === "gap") return { field: "gap", message: "Replace or remove this step." };
  const issue = desktopStepSchema.safeParse(step).error?.issues[0];
  if (issue) {
    switch (issue.path[0]) {
      case "origin":
        return {
          field: "origin",
          message:
            "Enter only the HTTPS origin, without a path, credentials or one-time link. Local tests can use HTTP on 127.0.0.1.",
        };
      case "approveButton":
        return { field: "approveButton", message: "Enter the exact name of the approval button." };
      case "confirmationText":
        return {
          field: "confirmationText",
          message: "Enter the text the browser shows after approval.",
        };
      case "text":
        return {
          field: "text",
          message: "Enter an example without private data or remove this step.",
        };
      case "scope":
        return { field: "scope", message: "Enter a group name or clear the field." };
      default:
        return { field: "label", message: "Enter the control’s exact name or test ID." };
    }
  }
  if (step.kind === "browser" && next && (next.kind !== "check" || next.state === "hidden")) {
    return { field: "after", message: "Add a visible desktop check immediately after sign-in." };
  }
}

// Keep one-time links out of all three sign-in fields, including incomplete drafts.
function browserInput(field: "origin" | "approveButton" | "confirmationText", value: string) {
  const trimmed = value.trim();
  if (field !== "origin") return /^https?:\/\//i.test(trimmed) ? "" : value;
  if (/[?#@\\]|\/.+/.test(trimmed.replace(/^https?:\/\//i, ""))) return "";
  return trimmed;
}

export function describeStep(step: Draft) {
  switch (step.kind) {
    case "gap":
      return { icon: TriangleAlert, name: "Private or unsupported action", detail: "" };
    case "browser":
      return {
        icon: Globe,
        name: "Browser sign-in",
        detail: URL.parse(step.origin)?.origin === step.origin ? step.origin : "",
      };
    case "drag": {
      const first = step.path[0]!,
        last = step.path.at(-1)!;
      return {
        icon: Route,
        name: "Drag",
        detail: `(${first.x}, ${first.y}) → (${last.x}, ${last.y})`,
      };
    }
    case "click": {
      const target = step.target;
      return {
        icon: MousePointer2,
        name: target.by === "point" || target.label ? "Click" : "Choose a control",
        detail: target.by === "point" ? `Position (${target.x}, ${target.y})` : target.label,
      };
    }
    case "input":
      return { icon: Keyboard, name: step.text ? "Type" : "Add example text", detail: step.text };
    case "press":
      return { icon: Keyboard, name: "Press", detail: step.key };
    case "scroll":
      return { icon: ArrowDownUp, name: "Scroll", detail: step.direction };
    case "check":
      return {
        icon: CircleCheck,
        name: !step.label
          ? "Choose what to check"
          : step.state === "hidden"
            ? "Check hidden"
            : "Check visible",
        detail: step.label
          ? [
              step.label,
              step.scope ? "in " + step.scope : "",
              step.timeoutMs ? "· " + step.timeoutMs / 1000 + "s" : "",
            ]
              .filter(Boolean)
              .join(" ")
          : "",
      };
  }
}

type Target = Pick<MacTest, "role" | "label">;
export function ControlFields({
  target,
  change,
  index,
  disabled,
  position,
  errorId,
}: {
  target: Target;
  change: (value: Target) => void;
  index?: number;
  disabled?: boolean;
  position?: string;
  errorId?: string;
}) {
  const prefix = index === undefined ? "" : `Step ${index + 1} `;
  const inputId = index === undefined ? "desktop-label" : "desktop-label-" + index;
  return (
    <div className="@container/target min-w-0">
      <div className="grid min-w-0 items-end gap-2 @2xs/target:grid-cols-[7.5rem_minmax(0,1fr)]">
        <SelectField
          label={prefix ? prefix + "control" : "Control"}
          options={position ? [{ value: "point", label: "Position" }, ...controls] : controls}
          value={position ? "point" : target.role}
          disabled={disabled}
          onValueChange={(value) => {
            const role = desktopLocatorKinds.find((k) => k === value);
            if (role) change({ role, label: target.label });
          }}
        />
        {position ? (
          <p className="text-xs text-muted-foreground tabular-nums">{position}</p>
        ) : (
          <Field className="min-w-0 gap-1.5">
            <FieldLabel className="text-xs" htmlFor={inputId}>
              {target.role === "id" ? "Test ID" : "Visible label"}
            </FieldLabel>
            <Input
              id={inputId}
              aria-label={prefix ? prefix + "label" : undefined}
              aria-invalid={errorId ? true : undefined}
              aria-describedby={errorId}
              autoComplete="off"
              disabled={disabled}
              maxLength={256}
              placeholder={
                target.role === "id"
                  ? "submit"
                  : target.role === "button"
                    ? "Continue"
                    : "Exact name"
              }
              value={target.label}
              onChange={(e) => change({ ...target, label: e.currentTarget.value })}
            />
          </Field>
        )}
      </div>
    </div>
  );
}

export function GroupScope({
  scope,
  change,
  disabled,
  errorId,
}: {
  scope: string;
  change: (value: string) => void;
  disabled?: boolean;
  errorId?: string;
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-medium">
      Within group (optional)
      <Input
        placeholder="Group name"
        maxLength={256}
        autoComplete="off"
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        disabled={disabled}
        value={scope}
        onChange={(e) => change(e.currentTarget.value)}
      />
    </label>
  );
}

export function EditStep({
  step,
  index,
  change,
  issue,
}: {
  step: Draft;
  index: number;
  change: (value: Draft) => void;
  issue?: ReviewIssue;
}) {
  const id = "Step " + (index + 1);
  const errorId = (field: string) =>
    issue?.field === field ? "desktop-step-error-" + index : undefined;
  switch (step.kind) {
    case "gap":
      return (
        <p className="text-sm text-muted-foreground">
          Remove this step to skip it, or replace it with a check. For browser approval, choose
          sign-in and verify the screen that appears back in the app.
        </p>
      );
    case "drag": {
      const { width, height, path } = step;
      const start = path[0]!,
        end = path.at(-1)!;
      const radius = Math.max(width, height) / 54;
      return (
        <figure className="grid gap-2">
          <svg
            aria-label="Recorded drag path from open circle to solid dot"
            role="img"
            viewBox={`0 0 ${width} ${height}`}
            className="max-h-36 w-full rounded-lg border bg-background text-foreground"
          >
            <rect width={width} height={height} fill="currentColor" opacity={0.045} />
            <polyline
              fill="none"
              stroke="currentColor"
              strokeLinejoin="round"
              strokeWidth={radius * 0.6}
              points={path.map((p) => p.x + "," + p.y).join(" ")}
            />
            <circle
              cx={start.x}
              cy={start.y}
              r={radius}
              fill="var(--background)"
              stroke="currentColor"
              strokeWidth={radius / 2}
            />
            <circle cx={end.x} cy={end.y} r={radius} fill="currentColor" />
          </svg>
          <figcaption className="text-xs leading-5 text-muted-foreground tabular-nums">
            {width} × {height} pt window · {path.length} points. Record again to change the path.
          </figcaption>
        </figure>
      );
    }
    case "browser":
      return (
        <>
          <p className="text-xs leading-5 text-muted-foreground">
            Use a dedicated test session in headless Chromium. Supply the one-time link during
            replay with <code>pnpm e2e:handoff</code>. Keep links and credentials out of this
            recording.
          </p>
          {(
            [
              ["origin", "Sign-in origin", "https://login.example.com"],
              ["approveButton", "Approval button", "Continue as QA"],
              ["confirmationText", "Browser confirmation", "Return to the app"],
            ] as const
          ).map(([key, label, example]) => (
            <label key={key} className="grid gap-1.5 text-xs font-medium">
              {label}
              <Input
                aria-label={id + " " + label}
                aria-invalid={errorId(key) ? true : undefined}
                aria-describedby={errorId(key)}
                autoComplete="off"
                spellCheck={false}
                value={step[key]}
                placeholder={example}
                maxLength={key === "origin" ? 2048 : 256}
                onChange={(e) =>
                  change({ ...step, [key]: browserInput(key, e.currentTarget.value) })
                }
                onBlur={() => {
                  if (key !== "origin") return;
                  const url = URL.parse(step.origin);
                  if (url && step.origin === url.origin + "/")
                    change({ ...step, origin: url.origin });
                }}
              />
            </label>
          ))}
          <SelectField
            label="Wait for sign-in link"
            value={String(step.timeoutMs ?? 60000)}
            options={[
              { value: "30000", label: "30 seconds" },
              { value: "60000", label: "1 minute" },
              { value: "120000", label: "2 minutes" },
              { value: "300000", label: "5 minutes" },
            ]}
            onValueChange={(value) => change({ ...step, timeoutMs: Number(value) })}
          />
          <p className="text-xs leading-5 text-muted-foreground">
            Follow with a visible check in the app. If sign-in is the last step, use the expected
            result.
          </p>
        </>
      );
    case "click": {
      const t = step.target;
      return (
        <ControlFields
          index={index}
          errorId={errorId("label")}
          target={t.by === "point" ? { role: "button", label: "" } : { role: t.by, label: t.label }}
          position={
            t.by === "point"
              ? `From the top left of a ${t.width} × ${t.height} pt window. Choose a named control to avoid using the pointer.`
              : undefined
          }
          change={({ role, label }) =>
            change({
              kind: "click",
              target: t.by === role ? { ...t, label } : { by: role, label },
            })
          }
        />
      );
    }
    case "input":
      return (
        <label className="grid gap-1.5 text-xs font-medium">
          Example text
          <Input
            aria-label={id + " example text"}
            aria-invalid={errorId("text") ? true : undefined}
            aria-describedby={errorId("text")}
            autoComplete="off"
            maxLength={512}
            value={step.text}
            placeholder="Leave out passwords and private data"
            onChange={(e) => change({ ...step, text: e.currentTarget.value })}
          />
        </label>
      );
    case "press":
      return (
        <SelectField
          value={step.key}
          label={id + " key"}
          options={desktopKeys.map((value) => ({ label: value, value }))}
          onValueChange={(value) => {
            const key = desktopKeys.find((k) => k === value);
            if (key) change({ ...step, key });
          }}
        />
      );
    case "scroll": {
      const directions = ["up", "down", "left", "right"] as const;
      return (
        <SelectField
          value={step.direction}
          label={id + " direction"}
          options={directions.map((value) => ({ label: value, value }))}
          onValueChange={(value) => {
            const direction = directions.find((d) => d === value);
            if (direction) change({ ...step, direction });
          }}
        />
      );
    }
    case "check":
      return (
        <>
          <ControlFields
            target={step}
            index={index}
            errorId={errorId("label")}
            change={(target) => change({ ...step, ...target })}
          />
          <div className="grid gap-2 @xs/steps:grid-cols-2">
            <SelectField
              label="Expected state"
              value={step.state ?? "visible"}
              options={[
                { value: "visible", label: "Visible" },
                { value: "hidden", label: "Hidden" },
              ]}
              onValueChange={(state) => {
                if (state === "visible" || state === "hidden") change({ ...step, state });
              }}
            />
            <SelectField
              label="Wait up to"
              value={step.timeoutMs ? String(step.timeoutMs) : "default"}
              options={[
                { value: "default", label: "Project default" },
                { value: "10000", label: "10 seconds" },
                { value: "30000", label: "30 seconds" },
                { value: "60000", label: "1 minute" },
                { value: "300000", label: "5 minutes" },
              ]}
              onValueChange={(value) =>
                change({ ...step, timeoutMs: value === "default" ? undefined : Number(value) })
              }
            />
          </div>
          <GroupScope
            scope={step.scope ?? ""}
            errorId={errorId("scope")}
            change={(scope) => change({ ...step, scope: scope || undefined })}
          />
        </>
      );
  }
}
