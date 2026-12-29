# THE VERSION LIVES HERE AND NOWHERE ELSE. setup.py reads this file rather
# than carrying a second copy - two numbers that must agree are two numbers
# that can disagree, and the wheel is where you find out.
__version__ = "3.3.8"

from .viewer import view, register_plugin
from .grid import Grid, grid, show_grid

__all__ = ["__version__", "view", "register_plugin", "Grid", "grid", "show_grid"]
