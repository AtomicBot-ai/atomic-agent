/**
 * The shape of a row in the vendored curated catalogue (model-catalog.ts).
 * Split out of that file to keep it under the 300-line limit; every field
 * comment names the agent catalogue field it is copied from.
 */

/** ATO-492: the four "what for" chips, Atomic Chat's words. */
export type ModelPurpose = "everyday" | "vision" | "coding" | "reasoning";

export interface CuratedModelMeta {
  /** Catalogue id, the join key against `atag models list`. */
  id: string;
  /** `name` — the catalogue's human title. */
  name: string;
  /** `description` — the one-line blurb the picker shows under the id. */
  description: string;
  /** `minRamGb` — below this the model does not run here at all. */
  minRamGb: number;
  /** `recommendedRamGb` — at or above this it runs comfortably. */
  recommendedRamGb: number;
  /** `fileSizeGb` — the weights download, in GB. */
  sizeGb: number;
  /**
   * `filename` — the weights file. ATO-3986: its quant (method, bits) is
   * what the model rows show as their quality chip (model-quant.ts).
   */
  filename: string;
  /** `contextLabel`. */
  contextLabel: string;
  /** `mmprojFileSizeGb` — the projector a vision model's pull also fetches. */
  mmprojSizeGb?: number;
  /** `supportsVision` — it reads images (a projector rides along). */
  vision: boolean;
  /** `recommendRank` — recommendation order, 1 first; unset = never auto-recommended. */
  recommendRank?: number;
  /**
   * ATO-492 (Nadya, 15.10, as in Atomic Chat): what the model is for, the
   * coloured chip a person chooses on. Desktop only: the agent's catalogue
   * has no such field yet, so it is not part of the verbatim copy above.
   */
  purpose?: ModelPurpose;
  /**
   * ATO-492: a mixture-of-experts model (only part of it works on each
   * word). Desktop only, like `purpose`; set by hand from the model's
   * name (-A3B / -A4B), because the id does not always carry it
   * (`qwen-3.5-35b` is Qwen 3.5 35B-A3B).
   */
  moe?: boolean;
  /** `tag`, when the catalogue sets one. */
  tag?: string;
  /** `uncensored` — reduced-refusal weights; never auto-recommended. */
  uncensored?: boolean;
  /**
   * `spotlight` — mirrors the agent catalogue's field of the same name: a new
   * family's launch. Marked rows put the "New: <name>" card on the chat
   * (renderer/model-spotlight.js). Set on launch day, removed when the launch
   * is over.
   */
  spotlight?: boolean;
}
