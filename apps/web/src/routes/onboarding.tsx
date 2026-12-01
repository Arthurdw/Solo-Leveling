import { useState, type ReactNode } from "react"
import { useNavigate } from "@tanstack/react-router"
import { ArrowLeft } from "lucide-react"
import { api, errorMessage } from "@/api/client"
import { useMe } from "@/api/queries"
import { keys, queryClient } from "@/api/query-client"
import type { Equipment, Me, Onboarding, PenaltyMode, Units } from "@/api/types"
import { Field, ModeTitle, NativeSelect, OptionCard, Segmented } from "@/components/controls"
import { Meter, SysTitle } from "@/components/hud"
import { InstallApp } from "@/components/install-app"
import { PushControl, RemindersEditor } from "@/components/reminders"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { saveSnapshot } from "@/lib/db"
import { distanceUnit, toMetres } from "@/lib/format"
import { EQUIPMENT, PENALTY_MODES, timezones } from "@/lib/options"

function guessUnits(): Units {
  const region = new Intl.Locale(navigator.language).maximize().region
  return region === "US" || region === "GB" || region === "LR" || region === "MM" ? "imperial" : "metric"
}

type Rep = "pushups" | "situps" | "squats"

/** A number or "I don't know yet" (null). Empty string while typing. */
type Answer = { value: string; unknown: boolean }

const STEPS = ["basics", "safety", "assessment", "setup", "awakening", "reminders", "install"] as const
type Step = (typeof STEPS)[number]

export function OnboardingPage() {
  const navigate = useNavigate()
  const { data: me } = useMe()
  const [step, setStep] = useState<Step>("basics")
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [units, setUnits] = useState<Units>(guessUnits)
  const [agreed, setAgreed] = useState(false)
  const [answers, setAnswers] = useState<Record<Rep | "run", Answer>>({
    pushups: { value: "", unknown: false },
    situps: { value: "", unknown: false },
    squats: { value: "", unknown: false },
    run: { value: "", unknown: false },
  })
  const [equipment, setEquipment] = useState<Equipment[]>([])
  const [penalty, setPenalty] = useState<PenaltyMode>("standard")
  const [awakening, setAwakening] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const index = STEPS.indexOf(step)
  const next = () => setStep(STEPS[Math.min(index + 1, STEPS.length - 1)])
  const back = () => setStep(STEPS[Math.max(index - 1, 0)])
  const submitted = me?.onboarded === true

  const answerValid = (a: Answer) => a.unknown || (a.value.trim() !== "" && Number(a.value) >= 0)
  const assessmentDone = Object.values(answers).every(answerValid)

  const submit = async () => {
    setBusy(true)
    setError(null)
    const num = (a: Answer) => (a.unknown ? null : Math.round(Number(a.value)))
    const body: Onboarding = {
      timezone,
      units,
      awakening,
      equipment,
      penalty_mode: penalty,
      assessment: {
        pushups: num(answers.pushups),
        situps: num(answers.situps),
        squats: num(answers.squats),
        run_m: answers.run.unknown ? null : toMetres(Number(answers.run.value), units),
      },
    }
    try {
      const updated = await api<Me>("/onboarding", { method: "POST", body })
      queryClient.setQueryData(keys.me, updated)
      void saveSnapshot("me", updated)
      next()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const setAnswer = (k: Rep | "run", patch: Partial<Answer>) =>
    setAnswers((a) => ({ ...a, [k]: { ...a[k], ...patch } }))

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-5 pt-[calc(var(--safe-top)+1rem)] pb-[calc(var(--safe-bottom)+1.25rem)]">
      <div className="flex items-center gap-3">
        {index > 0 && !submitted ? (
          <Button variant="ghost" size="icon" aria-label="Back" onClick={back} className="-ml-3">
            <ArrowLeft />
          </Button>
        ) : (
          <span className="size-11 -ml-3" />
        )}
        <Meter value={index + 1} max={STEPS.length} className="flex-1" />
        <span className="num w-10 text-right text-xs text-haze">
          {index + 1}/{STEPS.length}
        </span>
      </div>

      <div className="mt-6 flex-1">
        {step === "basics" && (
          <Section
            title="Where and how"
            lead={`Hi ${me?.display_name ?? "there"}. Your quest resets at 04:00 your time, so late-night sets still count for today.`}
          >
            <Field label="Time zone" htmlFor="tz" hint="Detected from this device. Changes apply from the next quest day.">
              <NativeSelect id="tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                {timezones().map((tz) => (
                  <option key={tz} value={tz}>
                    {tz.replaceAll("_", " ")}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Distance">
              <Segmented
                label="Distance units"
                value={units}
                onChange={setUnits}
                options={[
                  { value: "metric", label: "Kilometres" },
                  { value: "imperial", label: "Miles" },
                ]}
              />
            </Field>
          </Section>
        )}

        {step === "safety" && (
          <Section title="Before you start" lead="This is a training app, not medical advice.">
            <ul className="list-disc space-y-2 pl-5 text-frost marker:text-arc">
              <li>Check with a doctor first if you have a heart, joint or other health condition.</li>
              <li>Stop if you feel pain, dizziness or chest tightness. Sore muscles are normal; sharp pain is not.</li>
              <li>The app starts you below your limit on purpose. Let it build you up.</li>
            </ul>
            <OptionCard role="checkbox" checked={agreed} onSelect={() => setAgreed((a) => !a)} title="I understand">
              I train at my own risk and will listen to my body.
            </OptionCard>
          </Section>
        )}

        {step === "assessment" && (
          <Section
            title="Starting point"
            lead="Do one set of each until you can't do another clean rep, then enter the number. Not sure? Pick “I don't know yet” and you'll start at the easiest level."
          >
            {(["pushups", "situps", "squats"] as const).map((k) => (
              <AnswerField
                key={k}
                id={`max-${k}`}
                label={{ pushups: "Max push-ups in one set", situps: "Max sit-ups in one set", squats: "Max squats in one set" }[k]}
                unit="reps"
                answer={answers[k]}
                onChange={(p) => setAnswer(k, p)}
                step={1}
              />
            ))}
            <AnswerField
              id="run"
              label="Distance you can run comfortably"
              unit={distanceUnit(units)}
              answer={answers.run}
              onChange={(p) => setAnswer("run", p)}
              step={0.5}
              hint="Walking breaks are fine. This sets your starting distance."
            />
          </Section>
        )}

        {step === "setup" && (
          <Section title="Rules" lead="You can change both later in Settings.">
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium text-frost">Equipment you have</legend>
              {EQUIPMENT.map((e) => (
                <OptionCard
                  key={e.value}
                  role="checkbox"
                  checked={equipment.includes(e.value)}
                  onSelect={() =>
                    setEquipment((list) =>
                      list.includes(e.value) ? list.filter((x) => x !== e.value) : [...list, e.value],
                    )
                  }
                  title={e.title}
                >
                  {e.description}
                </OptionCard>
              ))}
            </fieldset>
            <fieldset className="space-y-2" role="radiogroup" aria-label="Missed days">
              <legend className="mb-2 text-sm font-medium text-frost">When you miss a day</legend>
              {PENALTY_MODES.map((m) => (
                <OptionCard key={m.value} checked={penalty === m.value} onSelect={() => setPenalty(m.value)} title={<ModeTitle title={m.title} xp={m.xp} />}>
                  {m.description}
                </OptionCard>
              ))}
            </fieldset>
          </Section>
        )}

        {step === "awakening" && (
          <Section title="Awakening" lead="Ease in over your first week, or take the full quest from day one.">
            <div role="radiogroup" aria-label="Awakening" className="space-y-2">
              <OptionCard checked={awakening} onSelect={() => setAwakening(true)} title="Start with the Awakening">
                Days 1–2: push-ups and squats. Days 3–4: add sit-ups. Days 5–7: add the run. From day 8: everything,
                plus challenges and penalties.
              </OptionCard>
              <OptionCard checked={!awakening} onSelect={() => setAwakening(false)} title="Skip it">
                All four objectives from today, at the level your test gave you.
              </OptionCard>
            </div>
          </Section>
        )}

        {step === "reminders" && (
          <Section title="Reminders" lead="The app nudges you when the quest arrives and when time runs short.">
            <PushControl />
            <RemindersEditor />
          </Section>
        )}

        {step === "install" && (
          <Section
            title="Install the app"
            lead="It opens full-screen from your home screen, works offline and keeps your logs safe until you're back online."
          >
            <InstallApp />
            <p className="text-sm text-haze">
              Your passkey is your only way in. Add a second device or a synced passkey in Settings so you can't get
              locked out.
            </p>
          </Section>
        )}
      </div>

      <div className="mt-8 space-y-2">
        {error && (
          <p role="alert" className="text-sm text-ember">
            {error}
          </p>
        )}
        {step === "awakening" ? (
          <Button size="lg" className="w-full" onClick={submit} disabled={busy}>
            {busy ? "Preparing your quest…" : "Accept the quest"}
          </Button>
        ) : step === "install" ? (
          <Button size="lg" className="w-full" onClick={() => void navigate({ to: "/", replace: true })}>
            Go to today's quest
          </Button>
        ) : (
          <Button
            size="lg"
            className="w-full"
            onClick={next}
            disabled={(step === "safety" && !agreed) || (step === "assessment" && !assessmentDone)}
          >
            {step === "reminders" ? "Continue" : "Next"}
          </Button>
        )}
      </div>
    </main>
  )
}

function Section({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <section className="space-y-5">
      <div>
        <SysTitle as="h1">{title}</SysTitle>
        <p className="mt-3 text-haze">{lead}</p>
      </div>
      {children}
    </section>
  )
}

function AnswerField({
  id,
  label,
  unit,
  answer,
  onChange,
  step,
  hint,
}: {
  id: string
  label: string
  unit: string
  answer: Answer
  onChange: (p: Partial<Answer>) => void
  step: number
  hint?: string
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Input
            id={id}
            type="number"
            inputMode={step < 1 ? "decimal" : "numeric"}
            min={0}
            step={step}
            className="num pr-12"
            value={answer.unknown ? "" : answer.value}
            disabled={answer.unknown}
            placeholder={answer.unknown ? "Lowest level" : "0"}
            onChange={(e) => onChange({ value: e.target.value })}
          />
          <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-haze">{unit}</span>
        </div>
        <button
          type="button"
          role="checkbox"
          aria-checked={answer.unknown}
          onClick={() => onChange({ unknown: !answer.unknown })}
          className={
            "h-11 shrink-0 rounded-md border px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-arc/60 " +
            (answer.unknown ? "border-arc/70 bg-arc/10 text-glow" : "border-frame text-haze hover:text-frost")
          }
        >
          I don't know yet
        </button>
      </div>
    </Field>
  )
}
