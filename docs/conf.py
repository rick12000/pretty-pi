project = "Pretty Pi"
copyright = "2026, Riccardo Doyle"
author = "Riccardo Doyle"
release = "0.1.1"
version = "0.1.1"

extensions = [
    "myst_parser",
    "sphinx_copybutton",
    "sphinxcontrib.mermaid",
]

myst_enable_extensions = [
    "colon_fence",
    "deflist",
    "smartquotes",
    "tasklist",
]

# Treat fenced ```mermaid code blocks as Sphinx mermaid directives
myst_fence_as_directive = ["mermaid"]

templates_path = ["_templates"]
exclude_patterns = ["_build", "Thumbs.db", ".DS_Store"]

mermaid_init_js = """
mermaid.initialize({
  startOnLoad: true,
  theme: 'base',
  themeVariables: {
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
    fontSize: '13px',
    primaryColor: '#eef4ff',
    primaryTextColor: '#14171c',
    primaryBorderColor: '#6d94ee',
    secondaryColor: '#f4f0ff',
    secondaryTextColor: '#14171c',
    secondaryBorderColor: '#9f7df5',
    tertiaryColor: '#f5f7fa',
    tertiaryTextColor: '#14171c',
    tertiaryBorderColor: '#cbd5e1',
    lineColor: '#5c7291',
    clusterBkg: '#f8fafc',
    clusterBorder: '#cbd5e1',
    edgeLabelBackground: '#ffffff',
    actorBkg: '#eef4ff',
    actorBorder: '#6d94ee',
    actorTextColor: '#14171c',
    signalColor: '#4c5564',
    signalTextColor: '#14171c',
    noteBkgColor: '#f4f0ff',
    noteBorderColor: '#9f7df5',
    noteTextColor: '#14171c'
  },
  flowchart: { curve: 'basis', padding: 14, htmlLabels: true },
  sequence: { mirrorActors: false, actorMargin: 45, messageMargin: 32, wrap: true }
});
"""

html_theme = "sphinx_rtd_theme"
html_theme_options = {
    "logo_only": True,
    "prev_next_buttons_location": "bottom",
    "style_external_links": True,
    "style_nav_header_background": "#111418",
    "collapse_navigation": False,
    "sticky_navigation": True,
    "navigation_depth": 3,
    "navigation_with_keys": True,
}

html_logo = "../src/assets/logo-full.png"
html_favicon = "../public/favicon-32.png"

html_static_path = ["_static"]
html_css_files = ["custom.css"]

html_context = {
    "display_github": True,
    "github_user": "rick12000",
    "github_repo": "pretty-pi",
    "github_version": "main",
    "conf_py_path": "/docs/",
}

root_doc = "index"
pygments_style = "monokai"
