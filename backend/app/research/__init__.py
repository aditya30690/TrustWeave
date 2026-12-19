"""Research Lab: offline evaluation of the image detectors on labelled datasets.

Kept separate from production detection: nothing here runs on a web request. Experiments are started from the
command line (python -m app.research.evaluate) and only their saved results are served (read-only) by
app.api.research.
"""
