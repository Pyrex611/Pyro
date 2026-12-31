import { describe, expect, it } from "vitest";
import { getWorkflowDefinition, normalizeWorkflowInput, toPublicWorkflowDefinition, type WorkflowContext } from "../workflows/definitions";
import { listSequenceDefinitions } from "./definitions";

const emptyContext = (): WorkflowContext => ({ leadIds: [], domains: [], people: [], stepOutputs: {} });

describe("sequence definitions", () => {
  it("registers sequences in the shared workflow registry", () => {
    const sequences = listSequenceDefinitions();
    expect(sequences.length).toBeGreaterThanOrEqual(4);
    for (const sequence of sequences) {
      expect(sequence.kind).toBe("sequence");
      expect(getWorkflowDefinition(sequence.id)?.name).toBe(sequence.name);
    }
    const publicDef = toPublicWorkflowDefinition(getWorkflowDefinition("sequence-clinic-to-verified-contact")!);
    expect(publicDef.kind).toBe("sequence");
    expect(publicDef.steps.map((step) => step.key)).toEqual([
      "clinics",
      "decision_makers",
      "work_emails",
      "phones",
      "summary",
    ]);
  });

  it("fans out decision-maker search across discovered clinic domains", () => {
    const definition = getWorkflowDefinition("sequence-clinic-to-verified-contact")!;
    const input = normalizeWorkflowInput(definition, {
      keyword: "med spa",
      location: "Columbus, OH",
      max_clinics: 2,
      max_people_per_clinic: 3,
    });
    const step = definition.steps.find((candidate) => candidate.key === "decision_makers")!;

    expect("skip" in step.buildInput(input, emptyContext())).toBe(true);

    const resolution = step.buildInput(input, {
      ...emptyContext(),
      domains: ["glowaesthetics.com", "buckeyeskin.com", "third.com"],
    });
    expect("inputs" in resolution).toBe(true);
    if ("inputs" in resolution) {
      expect(resolution.inputs).toEqual([
        { domain: "glowaesthetics.com", title: "Owner, Medical Director, Practice Manager", limit: 3 },
        { domain: "buckeyeskin.com", title: "Owner, Medical Director, Practice Manager", limit: 3 },
      ]);
    }
  });

  it("chains discovered people into verified email and optional phone steps", () => {
    const definition = getWorkflowDefinition("sequence-clinic-to-verified-contact")!;
    const input = normalizeWorkflowInput(definition, { keyword: "med spa", location: "Columbus, OH" });
    const context: WorkflowContext = {
      ...emptyContext(),
      domains: ["glowaesthetics.com"],
      people: [
        { name: "Sarah Vance", domain: "glowaesthetics.com", linkedinUrl: "https://linkedin.com/in/sv" },
        { name: "No Contact Details" },
      ],
    };

    const emailStep = definition.steps.find((step) => step.key === "work_emails")!;
    const emailResolution = emailStep.buildInput(input, context);
    expect("inputs" in emailResolution).toBe(true);
    if ("inputs" in emailResolution) {
      expect(emailResolution.inputs).toEqual([
        {
          fullName: "Sarah Vance",
          domain: "glowaesthetics.com",
          linkedinUrl: "https://linkedin.com/in/sv",
        },
      ]);
    }

    const phoneStep = definition.steps.find((step) => step.key === "phones")!;
    expect("skip" in phoneStep.buildInput(input, context)).toBe(true);

    const phoneInput = normalizeWorkflowInput(definition, {
      keyword: "med spa",
      location: "Columbus, OH",
      resolve_phone: "yes",
    });
    const phoneResolution = phoneStep.buildInput(phoneInput, context);
    expect("inputs" in phoneResolution).toBe(true);
    if ("inputs" in phoneResolution) {
      expect(phoneResolution.inputs[0]!.fullName).toBe("Sarah Vance");
    }
  });

  it("splits pasted domains and role categories for the other chains", () => {
    const domainsSequence = getWorkflowDefinition("sequence-domains-to-verified-contacts")!;
    const input = normalizeWorkflowInput(domainsSequence, {
      domains: "https://www.GlowAesthetics.com/about,\nbuckeyeskin.com",
    });
    const step = domainsSequence.steps.find((candidate) => candidate.key === "decision_makers")!;
    const resolution = step.buildInput(input, emptyContext());
    expect("inputs" in resolution).toBe(true);
    if ("inputs" in resolution) {
      expect(resolution.inputs.map((item) => item.domain)).toEqual(["glowaesthetics.com", "buckeyeskin.com"]);
    }

    const companySequence = getWorkflowDefinition("sequence-company-to-decision-maker-email")!;
    const companyInput = normalizeWorkflowInput(companySequence, { query: "med spas in Ohio" });
    const dmStep = companySequence.steps.find((candidate) => candidate.key === "decision_maker_emails")!;
    const dmResolution = dmStep.buildInput(companyInput, { ...emptyContext(), domains: ["glowaesthetics.com"] });
    expect("inputs" in dmResolution).toBe(true);
    if ("inputs" in dmResolution) {
      expect(dmResolution.inputs[0]).toEqual({
        domain: "glowaesthetics.com",
        categories: ["ceo", "operations", "finance"],
      });
    }
  });
});
