// "What We Found": plain-language findings built ONLY from numbers that were actually computed (browser pixel
// comparison, server SSIM / perceptual hash / SHA-256 / metadata / C2PA, and the three detectors' own outputs).
// Nothing here guesses what changed in a picture or adds new scores.

export const VERDICT_TONE = {
  likely_authentic: 'ok',
  likely_ai_generated: 'risk',
  possible_ai_modification: 'risk',
  mixed_signals: 'warn',
  inconclusive: 'muted',
};

export const AGREEMENT_LABEL = {
  agree: 'Detectors agree',
  disagree: 'Detectors disagree',
  partial: 'Partial (one detector unavailable)',
  insufficient: 'Not enough detectors',
};

export const DETECTOR_NAMES = { detectra: 'Detectra', smaug: 'Smaug', univfd: 'UnivFD' };

export function predictionLabel(prediction) {
  if (prediction === 'LIKELY_AI_GENERATED') return 'Likely AI-generated';
  if (prediction === 'LIKELY_AUTHENTIC') return 'Likely authentic';
  if (prediction === 'INCONCLUSIVE') return 'Inconclusive';
  return 'Unavailable';
}

// Swaps a server result so that it follows the swapped images. No model is run again.
export function swapServerResult(result) {
  if (!result) return result;
  const structure = result.structure
    ? { ...result.structure, phash_a: result.structure.phash_b, phash_b: result.structure.phash_a, frameSwapped: !result.structure.frameSwapped }
    : result.structure;
  return {
    ...result,
    images: [result.images[1], result.images[0]],
    structure,
    metadata_differences: (result.metadata_differences || []).map((d) => ({ ...d, a: d.b, b: d.a })),
  };
}

const pct = (v, digits = 1) => `${v.toFixed(digits)}%`;

function regionText(regions) {
  const names = [...new Set(regions.map((r) => r.label))];
  if (names.length === 1) return `the ${names[0]} of the image`;
  return `the ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} areas`;
}

// local: { stats, regions, meanDifferencePercent, aspectMismatch, identical }
// server: the /api/image/compare response (or null when not run yet)
export function buildFindings({ local, server, names }) {
  const out = [];
  const [nameA, nameB] = names;
  const exact = server ? server.exact_match : local?.identical;

  if (exact) {
    out.push({
      tone: 'ok',
      title: 'The files are identical',
      text: 'Both files contain exactly the same bytes, so their SHA-256 digital fingerprints match. They are the same file.',
    });
  } else if (exact === false) {
    out.push({
      tone: 'info',
      title: 'The digital fingerprints are different',
      text:
        'The SHA-256 fingerprints do not match, so these are different files. Re-saving, resizing or compressing a photo changes its fingerprint even when it looks the same.',
    });
  }

  if (local && !exact) {
    const { stats, regions, meanDifferencePercent } = local;
    const s = server?.structure;
    const sameScene = s ? s.same_scene_likely : null;

    if (stats.changedPercent < 0.5 && meanDifferencePercent < 2) {
      out.push({
        tone: 'ok',
        title: 'The images look almost the same',
        text: `Only ${pct(stats.changedPercent, 2)} of pixels differ by more than the sensitivity threshold. Differences this small usually come from compression or re-saving.`,
      });
    } else if (regions.concentrated && regions.regions.length) {
      out.push({
        tone: 'warn',
        title: 'Changes are concentrated in specific areas',
        text: `${pct(regions.topShare * 100, 0)} of the changed pixels sit in ${regionText(regions.regions)}, which covers about ${pct(regions.areaShare * 100, 0)} of the picture. Localised changes can come from editing, an added or removed object, or a moving subject. Inspect these areas in the change map.`,
      });
    } else if (stats.changedPercent >= 40 && sameScene) {
      out.push({
        tone: 'info',
        title: 'Differences are spread across the whole image',
        text: `${pct(stats.changedPercent)} of pixels differ, but the overall structure matches. Image-wide differences usually come from colour or brightness adjustments, filters, resizing, recompression or a slight shift or crop.`,
      });
    } else if (stats.changedPercent > 0.5) {
      out.push({
        tone: 'info',
        title: 'Some visual differences were found',
        text: `${pct(stats.changedPercent)} of pixels differ by more than the threshold, with a visual change intensity of ${pct(meanDifferencePercent)}. They are not concentrated in one clear area.`,
      });
    }

    if (s) {
      if (s.same_scene_likely && s.ssim >= 0.8) {
        out.push({
          tone: 'info',
          title: 'The images share substantial visual similarity',
          text: `Structural similarity (SSIM) is ${s.ssim.toFixed(3)} and the perceptual hashes differ in ${s.phash_distance} of 64 bits, so both images very likely show the same scene.`,
        });
      } else if (!s.same_scene_likely) {
        out.push({
          tone: 'info',
          title: 'The images appear to show different content',
          text: `Structural similarity is ${s.ssim.toFixed(3)} and the perceptual hashes differ in ${s.phash_distance} of 64 bits. A pixel comparison between unrelated pictures says little about editing.`,
        });
      }
    }
    if (local.aspectMismatch) {
      out.push({
        tone: 'warn',
        title: 'The images have different proportions',
        text: `${nameB} was stretched to ${nameA}'s frame for the comparison. Cropping or a different aspect ratio produces differences everywhere, so the change map is less reliable.`,
      });
    }
  }

  if (server) {
    server.images.forEach((image, index) => {
      const name = index === 0 ? nameA : nameB;
      const ai = image.ai_assessment;
      if (!ai) return;
      const flagged = Object.values(ai.detectors).filter((d) => d.prediction === 'LIKELY_AI_GENERATED').length;
      if (ai.verdict === 'possible_ai_modification') {
        out.push({ tone: 'risk', title: `${name} may be an AI-modified version`, text: ai.reason });
      } else if (ai.verdict === 'likely_ai_generated') {
        out.push({ tone: 'risk', title: `AI detectors flagged ${name}`, text: `${ai.reason} This is a model prediction, not proof.` });
      } else if (ai.agreement === 'disagree' || ai.verdict === 'mixed_signals') {
        out.push({
          tone: 'warn',
          title: `AI detectors disagree about ${name}`,
          text: `${flagged} of 3 detectors flagged it as likely AI-generated. Detectors are trained on different data and can disagree; treat the result as uncertain.`,
        });
      } else if (ai.verdict === 'inconclusive') {
        out.push({ tone: 'muted', title: `No clear AI assessment for ${name}`, text: ai.reason });
      }
      const c2pa = image.c2pa_verification;
      if (c2pa?.credentials_found) {
        out.push({
          tone: 'info',
          title: `${name} carries Content Credentials (C2PA)`,
          text: `Validation state: ${c2pa.validation_state || 'not reported'}${c2pa.claim_generator ? `, created with ${c2pa.claim_generator}` : ''}. Credentials describe the file's declared history; review them before relying on them.`,
        });
      }
    });

    const diffs = server.metadata_differences || [];
    if (diffs.length) {
      out.push({
        tone: 'info',
        title: 'Image information differs',
        text: `${diffs.length} metadata field${diffs.length === 1 ? '' : 's'} differ (for example ${diffs
          .slice(0, 3)
          .map((d) => d.field)
          .join(', ')}). Metadata can be removed or edited, so missing or different metadata is not proof of manipulation.`,
      });
    }
  }

  const needsMore = out.some((f) => f.tone === 'risk' || f.tone === 'warn');
  if (needsMore) {
    out.push({
      tone: 'muted',
      title: 'Further verification is recommended',
      text: 'Check the original source, ask for the camera original, compare with other copies and use reverse image search. Automated results support a decision; they do not replace it.',
    });
  }
  return out;
}

// One or two sentences for the summary card.
export function overallSummary({ local, server, names }) {
  if (server?.exact_match || (!server && local?.identical)) {
    return 'The two files are byte-for-byte identical. Any authenticity question applies equally to both.';
  }
  const parts = [];
  if (local) {
    parts.push(
      `${local.stats.similarityPercent >= 99.5 ? 'The images look almost the same' : `${local.stats.changedPercent.toFixed(1)}% of pixels visibly differ`}${
        local.regions.concentrated && local.regions.regions.length ? ', with the changes concentrated in a few areas' : ''
      }.`,
    );
  }
  if (server) {
    const [a, b] = server.images.map((i) => i.ai_assessment);
    if (a && b) parts.push(`AI assessment: ${names[0]} — ${a.label.toLowerCase()}; ${names[1]} — ${b.label.toLowerCase()}.`);
  } else {
    parts.push('Run the authenticity analysis to add AI detector results, structural similarity and fingerprints.');
  }
  return parts.join(' ');
}

// Text for "Ask Weave AI": only the computed evidence, no file names, hashes or images.
export function weaveQuestion({ local, server }) {
  const lines = ['Please explain this Smart Photo Comparison result in simple terms, without changing any of the results:'];
  if (local) {
    lines.push(`- Pixels changed above threshold: ${local.stats.changedPercent.toFixed(2)}% (visual change intensity ${local.meanDifferencePercent.toFixed(2)}%).`);
    if (local.regions.concentrated) lines.push(`- Changes concentrated in: ${local.regions.regions.map((r) => r.label).join(', ')}.`);
  }
  if (server) {
    lines.push(`- Digital fingerprints: ${server.exact_match ? 'match' : 'different'}.`);
    if (server.structure) lines.push(`- SSIM ${server.structure.ssim}; perceptual hash distance ${server.structure.phash_distance}/64.`);
    server.images.forEach((image, i) => {
      const ai = image.ai_assessment;
      if (ai) lines.push(`- Image ${i === 0 ? 'A' : 'B'} AI assessment: ${ai.label} (${AGREEMENT_LABEL[ai.agreement] || ai.agreement}).`);
    });
  }
  lines.push('What do these results mean, and what should I check next?');
  return lines.join('\n');
}

/* ---------- plain-language helpers for the summary (presentation only; no new scores) ---------- */

export const VOTE = {
  LIKELY_AI_GENERATED: { key: 'ai', short: 'AI', label: 'Says AI-generated', tone: 'risk' },
  LIKELY_AUTHENTIC: { key: 'real', short: 'Real', label: 'Says authentic', tone: 'ok' },
  INCONCLUSIVE: { key: 'unsure', short: 'Unsure', label: 'Inconclusive', tone: 'warn' },
};
const NO_VOTE = { key: 'none', short: 'N/A', label: 'Unavailable', tone: 'muted' };

// The detectors' actual predictions, as votes (the verdict itself still comes from the server).
export function detectorVotes(assessment) {
  const list = Object.entries(assessment?.detectors || {}).map(([key, d]) => ({
    key,
    name: DETECTOR_NAMES[key] || d.model || key,
    ...(VOTE[d.prediction] || NO_VOTE),
  }));
  const count = (k) => list.filter((v) => v.key === k).length;
  return { list, ai: count('ai'), real: count('real'), unsure: count('unsure'), none: count('none'), total: list.length };
}

export function votesSentence(votes) {
  if (!votes.total) return 'No detector results.';
  const answered = votes.total - votes.none;
  const parts = [];
  if (votes.ai) parts.push(`${votes.ai} of ${answered} say AI-generated`);
  if (votes.real) parts.push(`${votes.real} of ${answered} say authentic`);
  if (votes.unsure) parts.push(`${votes.unsure} inconclusive`);
  if (votes.none) parts.push(`${votes.none} unavailable`);
  return `${parts.join(', ')}.`;
}

// Words for the measured SSIM value. The bands only describe the number; 0.8 is the same-scene threshold the
// server already uses. They do not change any result.
export function ssimExplanation(ssim) {
  if (!Number.isFinite(ssim)) return null;
  if (ssim >= 0.95) return { tone: 'ok', label: 'Nearly identical structure', text: 'Shapes, edges and textures line up almost perfectly.' };
  if (ssim >= 0.8) return { tone: 'info', label: 'Same scene, some differences', text: 'The overall layout matches, but some details, edges or textures differ.' };
  if (ssim >= 0.5) return { tone: 'warn', label: 'Partly similar structure', text: 'Some structure is shared, but there are substantial differences (for example a crop, shift or large edit).' };
  return { tone: 'strong', label: 'Different structure', text: 'The pictures are laid out differently; they may show different content.' };
}

// Words for the pixel similarity. Describes how alike the pictures look, never authenticity.
export function similarityBand(similarityPercent) {
  if (similarityPercent >= 99.5) return { tone: 'ok', label: 'Almost identical' };
  if (similarityPercent >= 90) return { tone: 'info', label: 'Minor differences' };
  if (similarityPercent >= 60) return { tone: 'warn', label: 'Noticeable differences' };
  return { tone: 'strong', label: 'Major differences' };
}

// Headline for the summary card, from the server verdicts only.
export function overallHeadline({ local, server, names }) {
  if (server?.exact_match || (!server && local?.identical)) {
    return { tone: 'ok', title: 'The two files are identical', text: 'Same bytes, same digital fingerprint.' };
  }
  if (!server) {
    return { tone: 'muted', title: 'Visual comparison ready', text: 'Authenticity has not been checked yet.' };
  }
  const verdicts = server.images.map((i) => i.ai_assessment?.verdict);
  const flagged = verdicts.map((v, i) => (VERDICT_TONE[v] === 'risk' ? names[i] : null)).filter(Boolean);
  const unsure = verdicts.map((v, i) => (v === 'mixed_signals' ? names[i] : null)).filter(Boolean);
  if (flagged.length) {
    return { tone: 'risk', title: `AI signs detected in ${flagged.join(' and ')}`, text: 'Based on the AI detectors’ votes. Model predictions, not proof.' };
  }
  if (unsure.length) {
    return { tone: 'warn', title: `The detectors are unsure about ${unsure.join(' and ')}`, text: 'The detectors disagree, so treat the result as uncertain.' };
  }
  if (verdicts.every((v) => v === 'likely_authentic')) {
    return { tone: 'ok', title: 'No AI signs found in either image', text: 'All available detectors voted authentic. Model predictions, not proof.' };
  }
  return { tone: 'muted', title: 'No clear AI assessment', text: 'Not enough detector results to decide.' };
}

// "Overall Findings": short plain-English paragraphs about authenticity, visual differences and fingerprints.
export function overallFindings({ local, server, names }) {
  const out = [];
  const exact = server ? server.exact_match : local?.identical;

  if (server) {
    server.images.forEach((image, i) => {
      const a = image.ai_assessment;
      if (!a) return;
      const votes = detectorVotes(a);
      out.push({
        key: `auth-${i}`,
        topic: `${names[i]} — authenticity`,
        tone: VERDICT_TONE[a.verdict] || 'muted',
        title: a.label,
        text: `Detector votes: ${votesSentence(votes)} ${a.reason}`,
      });
    });
  } else {
    out.push({
      key: 'auth',
      topic: 'Authenticity',
      tone: 'muted',
      title: 'Not checked yet',
      text: 'Run the authenticity analysis to see how Detectra, Smaug and UnivFD assess each image.',
    });
  }

  if (local) {
    let text;
    let title;
    let tone;
    if (exact) {
      title = 'No differences';
      tone = 'ok';
      text = 'The files are the same, so the pictures are identical.';
    } else {
      const band = similarityBand(local.stats.similarityPercent);
      title = band.label;
      tone = band.tone === 'strong' ? 'warn' : band.tone;
      text = `${local.stats.changedPercent.toFixed(local.stats.changedPercent < 1 ? 2 : 1)}% of the pixels look different.`;
      if (local.regions.concentrated && local.regions.regions.length) {
        text += ` Most of the changes are in ${regionText(local.regions.regions)}; see the change map.`;
      } else if (local.stats.changedPercent > 0.5) {
        text += ' The changes are spread out rather than in one area, which often comes from resizing, compression, colour or brightness adjustments.';
      }
      const s = server?.structure;
      const ex = s && ssimExplanation(s.ssim);
      if (ex) text += ` Structure: ${ex.label.toLowerCase()} (SSIM ${s.ssim.toFixed(3)}).`;
      text += ' This measures how different the pictures look, not whether either one is fake.';
    }
    out.push({ key: 'visual', topic: 'Visual differences', tone, title, text });
  }

  if (exact === true || exact === false) {
    out.push({
      key: 'fingerprint',
      topic: 'Digital fingerprint',
      tone: exact ? 'ok' : 'info',
      title: exact ? 'Fingerprints match' : 'Fingerprints differ',
      text: exact
        ? `Both files are byte-for-byte the same${server ? ' (identical SHA-256 fingerprints)' : ''}.`
        : `These are different files${server ? ' (the SHA-256 fingerprints do not match)' : ''}. Any re-save, resize or compression changes a fingerprint, so this alone does not mean an image was manipulated.`,
    });
  }
  return out;
}
