# Proposed framework

Figure 1 shows the framework as five stages, each implemented in our study platform or analysis pipeline; Figure 2 shows the variables and hypotheses it tests.

**Stage 1: Adaptation design.** Seven HCI principles each became one adaptable setting:

- text size (legibility);
- target size (Fitts's law);
- button style (affordance);
- icon labels (recognition over recall);
- contrast (perceptibility);
- layout (information density);
- inline hints (help in context).

Their levels combine into 432 interface versions around a base configuration, so every learned preference can be read in terms of a principle.

**Stage 2: Preference elicitation.** Participants choose between two 4-second clips in which the base shop changes into a target interface. Clips let people judge an adaptation as it happens, without design vocabulary. Each person makes 70 main comparisons and 10 side-swapped repeats; both clips in a trial show the same product category, so content cannot sway the choice. The study runs in English or Urdu.

**Stage 3: Preference learning.** A Bradley–Terry model, fitted by MAP, estimates ten setting weights per person. The prior mean is the starting point:
- zero (scratch);
- the pooled weights of everyone else (global);
- the weights of the person's k-means cluster.

Clusters come from choices or from questionnaire answers. Every model is built leave-one-out, so a person's own data never shapes their prior, as for a genuinely new user. The repeats give each person's self-consistency, the ceiling for prediction accuracy.

**Stage 4: Adaptation generation.** "Freeze & generate" fixes all models once Session 1 is complete. It then builds four conditions per person:
- Static;
- Global;
- Cluster + 5 (cluster prior fine-tuned on the first five choices);
- Full personal.

A value-iteration agent finds the best interface, checked by brute-force search. Targets are restricted to 2–4 changed settings, the range shown in the clips, so the models are not extrapolated beyond what participants saw. The adaptation is applied 8 seconds into each task.

**Stage 5: Evaluation.** Participants complete four grocery tasks, one per condition, in balanced Latin-square order, answering the SUS and the SEQ after each; task time and success are logged, and a final ranking follows. The analysis uses:
- mixed-effects models with Holm correction;
- an equivalence test (TOST, ±5 SUS points) for Cluster + 5 against Full personal;
- a Friedman test on the rankings.

Stages 2–3 answer RQ1–RQ3 (how much feedback, which starting point, which clusters); stages 4–5 answer RQ4 (usability in use).

**Reuse.** Another domain or user group needs only four new parts:
- its own settings, derived from principles;
- clips recorded in its own interface;
- its own tasks;
- the questionnaires, in its own language.

The model, leave-one-out procedure, agent and analysis stay the same; the 2–4 change restriction and cluster rules are configuration values.

## Slide version (three sentences)

We turned seven HCI principles into seven adjustable interface settings. Participants then compared short clips of the shop changing, and from their choices we learned each person's preferences, starting from scratch, from everyone else or from a similar group. The platform then generates four adapted interfaces per person and tests them in real shopping tasks with the SUS, the SEQ, task time and a final ranking.
