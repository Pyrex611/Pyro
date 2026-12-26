import { describe, expect, it } from "vitest";
import {
  getWorkflowDefinition,
  normalizeWorkflowInput,
  toPublicWorkflowDefinition,
  WorkflowInputError,
  type WorkflowContext,
} from "./definitions";

const emptyContext = (): WorkflowContext => ({ leadIds: [], domains: [], stepOutputs: {} });

describe("workflow definitions", () => {
  it("normalizes defaults and numbers for the local clinic acquisition template", () => {
    const definition = getWorkflowDefinition("local-clinic-acquisition")!;
    const input = normalizeWorkflowInput(definition, {
      city: "Columbus",
      state: "OH",
      nppes_limit: "25",
    });

    expect(input.city).toBe("Columbus");
    expect(input.state).toBe("OH");
    expect(input.nppes_limit).toBe(25);
    expect(input.taxonomy_description).toBe("Dental Clinic/Center");
    expect(input.enumeration_type).toBe("NPI-2");
  });

  it("validates required and select fields", () => {
    const definition = getWorkflowDefinition("clinic-research")!;
    expect(() => normalizeWorkflowInput(definition, { website_url: "  " })).toThrow(WorkflowInputError);

    const local = getWorkflowDefinition("local-clinic-acquisition")!;
    expect(() =>
      normalizeWorkflowInput(local, {
        city: "Columbus",
        state: "OH",
        taxonomy_description: "Not a real taxonomy",
      })
    ).toThrow(/unsupported option/);
  });

  it("exposes serializable metadata without buildInput functions", () => {
    const publicDef = toPublicWorkflowDefinition(getWorkflowDefinition("clinic-research")!);
    expect(publicDef.steps.map((step) => step.key)).toEqual(["website_crawl", "decision_makers", "summary"]);
    expect((publicDef.steps[0] as any).buildInput).toBeUndefined();
    expect(JSON.stringify(publicDef)).toContain("clinic-research");
  });

  it("skips MoltSets when discovery produced no domains", () => {
    const definition = getWorkflowDefinition("local-clinic-acquisition")!;
    const step = definition.steps.find((candidate) => candidate.key === "moltsets_people")!;
    const input = normalizeWorkflowInput(definition, { city: "Columbus", state: "OH" });

    const resolution = step.buildInput(input, emptyContext());
    expect("skip" in resolution).toBe(true);

    const withDomains = step.buildInput(input, { ...emptyContext(), domains: ["glowaesthetics.com"] });
    expect("input" in withDomains && withDomains.input.domains).toBe("glowaesthetics.com");
  });

  it("derives the clinic domain for the research workflow people search", () => {
    const definition = getWorkflowDefinition("clinic-research")!;
    const step = definition.steps.find((candidate) => candidate.key === "decision_makers")!;
    const input = normalizeWorkflowInput(definition, {
      website_url: "https://www.glow-aesthetics.com/about",
      moltsets_limit: 8,
    });

    const resolution = step.buildInput(input, emptyContext());
    expect("input" in resolution).toBe(true);
    if ("input" in resolution) {
      expect(resolution.input.company_domain).toEqual(["glow-aesthetics.com"]);
      expect(resolution.input.limit).toBe(8);
    }
  });
});
