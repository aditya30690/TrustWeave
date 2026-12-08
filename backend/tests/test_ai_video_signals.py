"""Standalone regression tests for TrustWeave video detector disagreement reporting.
Run: python test_ai_video_signals.py
No model downloads or third-party test dependencies required.
"""
import ast
from pathlib import Path
import unittest
from unittest.mock import Mock

SOURCE = Path(__file__).resolve().parents[1] / "app" / "api" / "ai_video_analysis.py"
module = ast.parse(SOURCE.read_text(encoding='utf-8'))
functions = [n for n in module.body if isinstance(n, ast.FunctionDef) and n.name in {'_assess', '_analyse_frame'}]
ns = {
    'LIKELY_AI': 'LIKELY_AI_GENERATED',
    'LIKELY_AUTHENTIC': 'LIKELY_AUTHENTIC',
    'INCONCLUSIVE': 'INCONCLUSIVE',
    'MIN_FRAMES_FOR_ASSESSMENT': 3,
    'MOSTLY_FLAGGED_SHARE': 0.6,
    'NONE_FLAGGED_MIN_AUTHENTIC_SHARE': 0.5,
    'LABELS': {'LIKELY_AUTHENTIC': 'Not flagged'},
}
exec(compile(ast.Module(body=functions, type_ignores=[]), str(SOURCE), 'exec'), ns)


def frame(detectra=False, smaug=False, univfd=False):
    flags = {'detectra': detectra, 'smaug': smaug, 'univfd': univfd}
    return {
        'prediction': 'LIKELY_AI_GENERATED' if sum(flags.values()) >= 2 else 'LIKELY_AUTHENTIC',
        'detector_agreement': 'AGREE' if len(set(flags.values())) == 1 else 'DISAGREE',
        'mixed_signals': len(set(flags.values())) > 1,
        **{k: {'available': True, 'prediction': 'LIKELY_AI_GENERATED' if v else 'LIKELY_AUTHENTIC'} for k,v in flags.items()},
    }


class SignalTests(unittest.TestCase):
    def test_two_individual_flags_do_not_change_consensus(self):
        frames = [frame(), frame(), frame(detectra=True), frame(detectra=True)]
        a = ns['_assess'](frames)
        self.assertEqual(a['code'], 'NONE_FLAGGED')
        self.assertEqual(a['counts']['flagged_ai'], 0)
        self.assertEqual(a['detector_signals']['frames_with_disagreement'], 2)
        self.assertEqual(a['detector_signals']['frames_with_any_ai_flag'], 2)
        self.assertEqual(a['detector_signals']['per_detector_flagged'], {'detectra': 2, 'smaug': 0, 'univfd': 0})
        self.assertTrue(a['detector_signals']['mixed_signals'])
        self.assertIn('by a majority', a['label'])

    def test_all_agree_no_warning(self):
        a = ns['_assess']([frame(), frame(), frame(), frame()])
        self.assertFalse(a['detector_signals']['mixed_signals'])
        self.assertIsNone(a['detector_signals']['title'])

    def test_majority_ai_unchanged(self):
        a = ns['_assess']([frame(True, True), frame(True, True), frame(), frame()])
        self.assertEqual(a['code'], 'SOME_FLAGGED_AI')
        self.assertEqual(a['counts']['flagged_ai'], 2)

    def test_unavailable_detector_not_counted(self):
        f = frame()
        f['detectra'] = {'available': False, 'prediction': 'LIKELY_AI_GENERATED'}
        a = ns['_assess']([f, frame(), frame()])
        self.assertEqual(a['detector_signals']['per_detector_flagged']['detectra'], 0)

    def test_frame_fields_derived_without_changing_vote(self):
        ns['_run_detectra'] = lambda image: {'status':'success','prediction':'LIKELY_AI_GENERATED','ai_score':0.81}
        ns['run_smaug'] = lambda image: {'status':'success','prediction':'LIKELY_AUTHENTIC','ai_score':0.01}
        ns['run_univfd'] = lambda image: {'status':'success','prediction':'LIKELY_AUTHENTIC','ai_score':0.02}
        ns['_summary'] = lambda result, name: {'model':name,'available':True,'prediction':result['prediction'],'ai_score':result['ai_score']}
        ns['get_consensus_prediction'] = lambda *args: 'LIKELY_AUTHENTIC'
        ns['compare_detectors'] = lambda *args: 'DISAGREE'
        f = ns['_analyse_frame'](None)
        self.assertEqual(f['prediction'], 'LIKELY_AUTHENTIC')
        self.assertEqual(f['detectors_flagging'], ['detectra'])
        self.assertTrue(f['mixed_signals'])

if __name__ == '__main__':
    unittest.main(verbosity=2)
