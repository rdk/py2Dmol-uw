"""Internal contact, scatter, and explicit bond parsing/validation helpers."""

import re

import numpy as np


def parse_contact_color(color_str):
    """
    Parse color string to RGB dict.
    Supports color names, hex codes, and rgba format.

    Args:
        color_str (str): Color string (name, hex, or rgba)

    Returns:
        dict or None: {"r": int, "g": int, "b": int} or None if invalid
    """
    if not color_str or not isinstance(color_str, str):
        return None

    color_lower = color_str.lower().strip()

    # Common color names
    color_names = {
        'red': {'r': 255, 'g': 0, 'b': 0},
        'green': {'r': 0, 'g': 255, 'b': 0},
        'blue': {'r': 0, 'g': 0, 'b': 255},
        'yellow': {'r': 255, 'g': 255, 'b': 0},
        'orange': {'r': 255, 'g': 165, 'b': 0},
        'purple': {'r': 128, 'g': 0, 'b': 128},
        'cyan': {'r': 0, 'g': 255, 'b': 255},
        'magenta': {'r': 255, 'g': 0, 'b': 255},
        'pink': {'r': 255, 'g': 192, 'b': 203},
        'brown': {'r': 165, 'g': 42, 'b': 42},
        'black': {'r': 0, 'g': 0, 'b': 0},
        'white': {'r': 255, 'g': 255, 'b': 255},
        'gray': {'r': 128, 'g': 128, 'b': 128},
        'grey': {'r': 128, 'g': 128, 'b': 128}
    }

    if color_lower in color_names:
        return color_names[color_lower]

    # Hex color (#ff0000 or ff0000)
    if color_str.startswith('#') or (len(color_str) == 6 and all(c in '0123456789abcdefABCDEF' for c in color_str)):
        hex_str = color_str[1:] if color_str.startswith('#') else color_str
        if len(hex_str) == 6:
            try:
                r = int(hex_str[0:2], 16)
                g = int(hex_str[2:4], 16)
                b = int(hex_str[4:6], 16)
                return {'r': r, 'g': g, 'b': b}
            except ValueError:
                return None

    # RGBA format: rgba(255, 0, 0, 0.8) or rgb(255, 0, 0)
    rgba_match = re.match(r'rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)', color_str)
    if rgba_match:
        try:
            r = int(rgba_match.group(1))
            g = int(rgba_match.group(2))
            b = int(rgba_match.group(3))
            return {'r': r, 'g': g, 'b': b}
        except (ValueError, IndexError):
            return None

    return None


def parse_contacts_file(filepath):
    """
    Parse .cst contact file.

    Args:
        filepath (str): Path to .cst file

    Returns:
        list: List of contact arrays
    """
    contacts = []
    try:
        with open(filepath, 'r') as f:
            lines = f.readlines()

        for line in lines:
            trimmed = line.strip()
            # Skip empty lines and comment lines (starting with #)
            if not trimmed or trimmed.startswith('#'):
                continue

            parts = trimmed.split()

            # Position indices format: "10 50 1.0" or "10 50 1.0 red" (weight is required)
            if len(parts) >= 3:
                try:
                    idx1 = int(parts[0])
                    idx2 = int(parts[1])
                    weight = float(parts[2])

                    if weight > 0:
                        contact = [idx1, idx2, weight]
                        # Optional color (4th part and beyond)
                        if len(parts) >= 4:
                            color_str = ' '.join(parts[3:])  # Join in case color has spaces
                            color = parse_contact_color(color_str)
                            if color:
                                contact.append(color)
                        contacts.append(contact)
                        continue
                except (ValueError, IndexError):
                    pass

            # Chain + residue format: "A 10 B 50 0.5" or "A 10 B 50 0.5 yellow" (weight is required)
            if len(parts) >= 5:
                try:
                    chain1 = parts[0]
                    res1 = int(parts[1])
                    chain2 = parts[2]
                    res2 = int(parts[3])
                    weight = float(parts[4])

                    if weight > 0:
                        contact = [chain1, res1, chain2, res2, weight]
                        # Optional color (6th part and beyond)
                        if len(parts) >= 6:
                            color_str = ' '.join(parts[5:])  # Join in case color has spaces
                            color = parse_contact_color(color_str)
                            if color:
                                contact.append(color)
                        contacts.append(contact)
                except (ValueError, IndexError):
                    pass
    except Exception as e:
        print(f"Error parsing contacts file '{filepath}': {e}")
        return []

    return contacts


# WHERE THE COLOUR SITS DEPENDS ON THE FORM, and this is the one table
# that says so. A contact is written three ways, and each puts its weight
# and its colour in a different slot:
#
#   [idx1, idx2, weight, color?]                          indices
#   [chain1, res1, chain2, res2, weight, color?]          chain + residue
#   [{...}, {...}, weight, color?]                        addresses
#
# src/core/mol.js's _resolveContactToIndices reads exactly these, and it
# takes a colour only as an OBJECT - a string there is dropped without a
# word. So the string has to be parsed here, at the slot the form names.

def contact_form(contact):
    """(the colour's index, the two ends) for a contact, or None.

    The ends come back as whatever was written - numbers, chain/residue
    pairs, or address dicts - because the only thing asked of them here is
    whether the two are the SAME, which needs no structure to answer.
    """
    if not isinstance(contact, (list, tuple, np.ndarray)):
        return None
    if isinstance(contact, np.ndarray) and contact.ndim != 1:
        return None
    if len(contact) < 3:
        return None
    if isinstance(contact[0], (str, np.str_)) and len(contact) >= 5:
        return 5, ((str(contact[0]), contact[1]), (str(contact[2]), contact[3]))
    return 3, (contact[0], contact[1])


def process_contacts(contacts, to_json_native):
    """
    Process contacts input (filepath string or list of lists).

    Args:
        contacts: Either a filepath (str) or list of contact arrays
        to_json_native: Callable converting numpy scalars/arrays to JSON-safe Python values

    Returns:
        list: List of contact arrays, or None if invalid
    """
    if contacts is None:
        return None

    if isinstance(contacts, str):
        # Filepath - parse it
        return parse_contacts_file(contacts)
    elif isinstance(contacts, (list, tuple, np.ndarray)):
        validated = []
        for contact in contacts:
            form = contact_form(contact)
            if form is None:
                print(f"Warning: Skipping invalid contact: {contact}")
                continue
            slot, (end1, end2) = form
            if end1 == end2:
                print(f"Warning: contact {contact} joins a position to"
                      " itself, which draws nothing - a contact is a line"
                      " between two points. To colour one residue, use"
                      ' add_pdb(..., color={"position": {index: "#hex"}})'
                      " or set_color(color, position=index).")
                continue
            contact = to_json_native(list(contact))
            if len(contact) > slot and isinstance(contact[slot], str):
                parsed = parse_contact_color(contact[slot])
                if parsed:
                    contact[slot] = parsed
                else:
                    print(f"Warning: contact colour {contact[slot]!r} was not"
                          " understood - drawing it in the default colour.")
                    contact = contact[:slot]
            validated.append(contact)
        return validated if validated else None
    else:
        print(f"Error: contacts must be a filepath (str) or list of lists, got {type(contacts)}")
        return None


def parse_scatter_csv(filepath):
    """
    Parse a CSV file containing scatter plot data.

    Expected format:
    - First row: header with 2 columns (xlabel, ylabel)
    - Subsequent rows: x,y numeric data pairs

    Args:
        filepath (str): Path to CSV file

    Returns:
        dict: {"data": [[x1, y1], [x2, y2], ...], "xlabel": str, "ylabel": str}
              or None if parsing fails
    """
    try:
        with open(filepath, 'r') as f:
            lines = f.readlines()

        if len(lines) < 2:
            print(f"Error: CSV file '{filepath}' must have at least a header row and one data row")
            return None

        # Parse header (first row)
        header = [h.strip() for h in lines[0].strip().split(',')]
        if len(header) < 2:
            print(f"Error: CSV file '{filepath}' must have at least 2 columns")
            return None

        xlabel = header[0]
        ylabel = header[1]

        # Parse data rows
        scatter_data = []
        for i, line in enumerate(lines[1:], start=2):
            line = line.strip()
            if not line:  # Skip empty lines
                continue

            values = [v.strip() for v in line.split(',')]
            if len(values) < 2:
                print(f"Warning: Skipping row {i} in '{filepath}' (insufficient columns)")
                continue

            try:
                x = float(values[0])
                y = float(values[1])
                scatter_data.append([x, y])
            except (ValueError, TypeError):
                print(f"Warning: Skipping row {i} in '{filepath}' (non-numeric values)")
                continue

        if len(scatter_data) == 0:
            print(f"Error: No valid data points found in CSV file '{filepath}'")
            return None

        return {
            "data": scatter_data,
            "xlabel": xlabel,
            "ylabel": ylabel
        }

    except Exception as e:
        print(f"Error parsing scatter CSV file '{filepath}': {e}")
        return None


def process_scatter(scatter):
    """
    Process scatter input (filepath string or list/array of points).

    Args:
        scatter: Either:
            - String: filepath to CSV file (returns dict with data, xlabel, ylabel)
            - List/array: [[x1, y1], [x2, y2], ...] or [(x1, y1), (x2, y2), ...]
              (returns list format)

    Returns:
        dict: {"data": [[x1, y1], ...], "xlabel": str, "ylabel": str} if CSV
        list: [[x1, y1], ...] if list input
        None if invalid
    """
    if scatter is None:
        return None

    if isinstance(scatter, str):
        # Filepath - parse CSV
        return parse_scatter_csv(scatter)
    elif isinstance(scatter, (list, tuple, np.ndarray)):
        # List/array of points - validate format
        validated = []
        for i, point in enumerate(scatter):
            if isinstance(point, (list, tuple)) and len(point) >= 2:
                try:
                    x = float(point[0])
                    y = float(point[1])
                    validated.append([x, y])
                except (ValueError, TypeError):
                    print(f"Warning: Skipping invalid scatter point at index {i}: {point}")
            elif isinstance(point, np.ndarray) and point.shape == (2,):
                try:
                    x = float(point[0])
                    y = float(point[1])
                    validated.append([x, y])
                except (ValueError, TypeError):
                    print(f"Warning: Skipping invalid scatter point at index {i}: {point}")
            else:
                print(f"Warning: Skipping invalid scatter point at index {i}: {point} (must be [x, y] pair)")

        if len(validated) == 0:
            print(f"Error: No valid scatter points found in provided data")
            return None

        return validated
    else:
        print(f"Error: scatter must be a filepath (str) or list/array of [x, y] points, got {type(scatter)}")
        return None


def process_bonds(bonds):
    """
    Process bonds input (list of bond pairs).

    Args:
        bonds: List of bond arrays, where each bond is [idx1, idx2]

    Returns:
        list: List of validated bond pairs [[idx1, idx2], ...], or None if invalid
    """
    if bonds is None:
        return None

    if not isinstance(bonds, (list, tuple, np.ndarray)):
        print(f"Error: bonds must be a list of [idx1, idx2] pairs, got {type(bonds)}")
        return None

    # Validate and process bonds
    validated_bonds = []
    for bond in bonds:
        if isinstance(bond, (list, tuple, np.ndarray)) and len(bond) >= 2:
            try:
                idx1, idx2 = int(bond[0]), int(bond[1])
                # Validate indices
                if idx1 >= 0 and idx2 >= 0 and idx1 != idx2:
                    validated_bonds.append([idx1, idx2])
                else:
                    print(f"Warning: Skipping invalid bond {bond} (indices must be non-negative and distinct)")
            except (ValueError, TypeError):
                print(f"Warning: Skipping invalid bond {bond} (indices must be integers)")
        else:
            print(f"Warning: Skipping invalid bond format {bond} (expected [idx1, idx2])")

    return validated_bonds if validated_bonds else None
