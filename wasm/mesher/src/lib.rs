#![allow(static_mut_refs)]

#[cfg(target_feature = "simd128")]
use core::arch::wasm32::*;
use core::f64::consts::PI;

struct ConeSpec {
    dist: f64,
    cc: f64,
    inv_den: f64,
    dirs: Vec<f64>,
}

impl ConeSpec {
    fn new(dist: f64, tilt: f64, n_pts: usize, rot: f64) -> Self {
        let cc = tilt.cos();
        let sn = tilt.sin();
        let mut dirs = Vec::with_capacity(n_pts * 2);
        for q in 0..n_pts {
            let a = rot + (q as f64) * 2.0 * PI / (n_pts as f64);
            dirs.push(a.cos() * sn);
            dirs.push(a.sin() * sn);
        }
        Self {
            dist,
            cc,
            inv_den: 1.0 / ((n_pts + 1) as f64),
            dirs,
        }
    }
}

struct OutBuffers {
    p_buf: Vec<f32>,
    n_buf: Vec<f32>,
    enc_buf: Vec<u8>,
    res_buf: Vec<f32>,
    idx_buf: Vec<u32>,
    v_count: usize,
    i_count: usize,
}

impl OutBuffers {
    fn new(init_v_cap: usize) -> Self {
        Self {
            p_buf: Vec::with_capacity(init_v_cap * 3),
            n_buf: Vec::with_capacity(init_v_cap * 3),
            enc_buf: Vec::with_capacity(init_v_cap * 4),
            res_buf: Vec::with_capacity(init_v_cap),
            idx_buf: Vec::with_capacity(init_v_cap * 6),
            v_count: 0,
            i_count: 0,
        }
    }

    fn reset(&mut self) {
        self.p_buf.clear();
        self.n_buf.clear();
        self.enc_buf.clear();
        self.res_buf.clear();
        self.idx_buf.clear();
        self.v_count = 0;
        self.i_count = 0;
    }
}

struct SplatScratch {
    ex: Vec<f32>,
    ey: Vec<f32>,
    ez: Vec<f32>,
    dy2: Vec<f32>,
    dz2: Vec<f32>,
}

impl SplatScratch {
    fn ensure(&mut self, need: usize) {
        if self.ex.len() < need {
            self.ex.resize(need, 0.0);
            self.ey.resize(need, 0.0);
            self.ez.resize(need, 0.0);
            self.dy2.resize(need, 0.0);
            self.dz2.resize(need, 0.0);
        }
    }
}

struct MesherState {
    in_coords: Vec<f32>,
    in_owners: Vec<i32>,
    in_chains: Vec<u32>,
    in_vals: Vec<f32>,
    in_surf_pos: Vec<f32>,
    out_pos: Vec<f32>,
    out_normals_oct: Vec<i16>,
    out_enc: Vec<u8>,
    out_res: Vec<f32>,
    out_idx_u32: Vec<u32>,
    out_idx_u16: Vec<u16>,
    out_v_count: usize,
    out_i_count: usize,
    out_index_bits: u32,
    out_cx: f64,
    out_cy: f64,
    out_cz: f64,
    out_radius: f64,
    out_idw_vals: Vec<f32>,
    out_nbr_idx: Vec<i32>,
    out_nbr_w: Vec<f32>,
    ob: OutBuffers,
    scratch: SplatScratch,
    near_cones: Option<[ConeSpec; 2]>,
    far_cones: Option<[ConeSpec; 3]>,
}

impl MesherState {
    const fn empty() -> Self {
        Self {
            in_coords: Vec::new(),
            in_owners: Vec::new(),
            in_chains: Vec::new(),
            in_vals: Vec::new(),
            in_surf_pos: Vec::new(),
            out_pos: Vec::new(),
            out_normals_oct: Vec::new(),
            out_enc: Vec::new(),
            out_res: Vec::new(),
            out_idx_u32: Vec::new(),
            out_idx_u16: Vec::new(),
            out_v_count: 0,
            out_i_count: 0,
            out_index_bits: 16,
            out_cx: 0.0,
            out_cy: 0.0,
            out_cz: 0.0,
            out_radius: 0.0,
            out_idw_vals: Vec::new(),
            out_nbr_idx: Vec::new(),
            out_nbr_w: Vec::new(),
            ob: OutBuffers {
                p_buf: Vec::new(),
                n_buf: Vec::new(),
                enc_buf: Vec::new(),
                res_buf: Vec::new(),
                idx_buf: Vec::new(),
                v_count: 0,
                i_count: 0,
            },
            scratch: SplatScratch {
                ex: Vec::new(),
                ey: Vec::new(),
                ez: Vec::new(),
                dy2: Vec::new(),
                dz2: Vec::new(),
            },
            near_cones: None,
            far_cones: None,
        }
    }

    fn ensure_cones(&mut self) {
        if self.near_cones.is_none() {
            self.near_cones = Some([
                ConeSpec::new(1.2, 0.5, 5, 0.0),
                ConeSpec::new(1.8, 0.7, 5, 0.6),
            ]);
            self.far_cones = Some([
                ConeSpec::new(2.6, 0.45, 5, 0.3),
                ConeSpec::new(3.6, 0.6, 6, 0.9),
                ConeSpec::new(4.8, 0.5, 6, 0.1),
            ]);
        }
    }
}

static mut STATE: MesherState = MesherState::empty();

#[inline(always)]
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

#[no_mangle]
pub extern "C" fn ensure_coords_buf(len: usize) -> *mut f32 {
    unsafe {
        if STATE.in_coords.len() < len {
            STATE.in_coords.resize(len, 0.0);
        }
        STATE.in_coords.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn ensure_owners_buf(len: usize) -> *mut i32 {
    unsafe {
        if STATE.in_owners.len() < len {
            STATE.in_owners.resize(len, 0);
        }
        STATE.in_owners.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn ensure_chains_buf(len: usize) -> *mut u32 {
    unsafe {
        if STATE.in_chains.len() < len {
            STATE.in_chains.resize(len, 0);
        }
        STATE.in_chains.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn ensure_vals_buf(len: usize) -> *mut f32 {
    unsafe {
        if STATE.in_vals.len() < len {
            STATE.in_vals.resize(len, 0.0);
        }
        STATE.in_vals.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn ensure_surf_pos_buf(len: usize) -> *mut f32 {
    unsafe {
        if STATE.in_surf_pos.len() < len {
            STATE.in_surf_pos.resize(len, 0.0);
        }
        STATE.in_surf_pos.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn out_vertex_count() -> usize {
    unsafe { STATE.out_v_count }
}

#[no_mangle]
pub extern "C" fn out_index_count() -> usize {
    unsafe { STATE.out_i_count }
}

#[no_mangle]
pub extern "C" fn out_index_bits() -> u32 {
    unsafe { STATE.out_index_bits }
}

#[no_mangle]
pub extern "C" fn out_positions_ptr() -> *const f32 {
    unsafe { STATE.out_pos.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_normals_oct_ptr() -> *const i16 {
    unsafe { STATE.out_normals_oct.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_enclosure_ptr() -> *const u8 {
    unsafe { STATE.out_enc.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_res_ids_ptr() -> *const f32 {
    unsafe { STATE.out_res.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_indices_u32_ptr() -> *const u32 {
    unsafe { STATE.out_idx_u32.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_indices_u16_ptr() -> *const u16 {
    unsafe { STATE.out_idx_u16.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_centre_x() -> f64 {
    unsafe { STATE.out_cx }
}

#[no_mangle]
pub extern "C" fn out_centre_y() -> f64 {
    unsafe { STATE.out_cy }
}

#[no_mangle]
pub extern "C" fn out_centre_z() -> f64 {
    unsafe { STATE.out_cz }
}

#[no_mangle]
pub extern "C" fn out_radius() -> f64 {
    unsafe { STATE.out_radius }
}

#[no_mangle]
pub extern "C" fn out_idw_values_ptr() -> *const f32 {
    unsafe { STATE.out_idw_vals.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_idw_nbr_idx_ptr() -> *const i32 {
    unsafe { STATE.out_nbr_idx.as_ptr() }
}

#[no_mangle]
pub extern "C" fn out_idw_nbr_w_ptr() -> *const f32 {
    unsafe { STATE.out_nbr_w.as_ptr() }
}

#[inline(always)]
fn fill_gaussian_axis_1d(
    exp_out: &mut [f32],
    mut d2_out: Option<&mut [f32]>,
    coord: f64,
    org: f64,
    h: f64,
    inv2s2: f64,
    idx0: usize,
    idx1: usize,
) {
    let mut len = 0usize;
    for k in idx0..=idx1 {
        let d = org + (k as f64) * h - coord;
        let d2 = d * d;
        if let Some(ref mut out) = d2_out {
            out[len] = d2 as f32;
        }
        exp_out[len] = (-d2 * inv2s2).exp() as f32;
        len += 1;
    }
}

#[inline(always)]
fn splat_row_mode0(v_slice: &mut [f32], ex_slice: &[f32], eyz: f32) {
    let n = v_slice.len();
    #[cfg(target_feature = "simd128")]
    {
        let eyz4 = f32x4_splat(eyz);
        let mut idx = 0usize;
        let vp = v_slice.as_mut_ptr();
        let ep = ex_slice.as_ptr();
        while idx + 4 <= n {
            unsafe {
                let v = (vp.add(idx) as *const v128).read_unaligned();
                let e = (ep.add(idx) as *const v128).read_unaligned();
                let res = f32x4_add(v, f32x4_mul(e, eyz4));
                (vp.add(idx) as *mut v128).write_unaligned(res);
            }
            idx += 4;
        }
        while idx < n {
            v_slice[idx] += ex_slice[idx] * eyz;
            idx += 1;
        }
    }
    #[cfg(not(target_feature = "simd128"))]
    {
        for idx in 0..n {
            v_slice[idx] += ex_slice[idx] * eyz;
        }
    }
}

#[inline(always)]
fn splat_row_mode1(
    v_slice: &mut [f32],
    w_slice: &mut [f32],
    o_slice: &mut [i32],
    ex_slice: &[f32],
    eyz: f32,
    own: i32,
) {
    let n = v_slice.len();
    #[cfg(target_feature = "simd128")]
    {
        let eyz4 = f32x4_splat(eyz);
        let own4 = i32x4_splat(own);
        let mut idx = 0usize;
        let vp = v_slice.as_mut_ptr();
        let wp = w_slice.as_mut_ptr();
        let op = o_slice.as_mut_ptr();
        let ep = ex_slice.as_ptr();
        while idx + 4 <= n {
            unsafe {
                let v = (vp.add(idx) as *const v128).read_unaligned();
                let w_old = (wp.add(idx) as *const v128).read_unaligned();
                let o_old = (op.add(idx) as *const v128).read_unaligned();
                let e = (ep.add(idx) as *const v128).read_unaligned();
                let w_new = f32x4_mul(e, eyz4);
                let v_new = f32x4_add(v, w_new);
                let mask = f32x4_gt(w_new, w_old);
                let w_sel = v128_bitselect(w_new, w_old, mask);
                let o_sel = v128_bitselect(own4, o_old, mask);
                (vp.add(idx) as *mut v128).write_unaligned(v_new);
                (wp.add(idx) as *mut v128).write_unaligned(w_sel);
                (op.add(idx) as *mut v128).write_unaligned(o_sel);
            }
            idx += 4;
        }
        while idx < n {
            let w = ex_slice[idx] * eyz;
            v_slice[idx] += w;
            if w > w_slice[idx] {
                w_slice[idx] = w;
                o_slice[idx] = own;
            }
            idx += 1;
        }
    }
    #[cfg(not(target_feature = "simd128"))]
    {
        for idx in 0..n {
            let w = ex_slice[idx] * eyz;
            v_slice[idx] += w;
            if w > w_slice[idx] {
                w_slice[idx] = w;
                o_slice[idx] = own;
            }
        }
    }
}

#[inline(always)]
fn splat_row_mode2(
    v_slice: &mut [f32],
    w_slice: &mut [f32],
    ex_slice: &[f32],
    eyz: f32,
    val: f32,
) {
    let n = v_slice.len();
    #[cfg(target_feature = "simd128")]
    {
        let eyz4 = f32x4_splat(eyz);
        let val4 = f32x4_splat(val);
        let mut idx = 0usize;
        let vp = v_slice.as_mut_ptr();
        let wp = w_slice.as_mut_ptr();
        let ep = ex_slice.as_ptr();
        while idx + 4 <= n {
            unsafe {
                let v = (vp.add(idx) as *const v128).read_unaligned();
                let w_old = (wp.add(idx) as *const v128).read_unaligned();
                let e = (ep.add(idx) as *const v128).read_unaligned();
                let w = f32x4_mul(e, eyz4);
                let v_new = f32x4_add(v, f32x4_mul(w, val4));
                let w_new = f32x4_add(w_old, w);
                (vp.add(idx) as *mut v128).write_unaligned(v_new);
                (wp.add(idx) as *mut v128).write_unaligned(w_new);
            }
            idx += 4;
        }
        while idx < n {
            let w = ex_slice[idx] * eyz;
            v_slice[idx] += w * val;
            w_slice[idx] += w;
            idx += 1;
        }
    }
    #[cfg(not(target_feature = "simd128"))]
    {
        for idx in 0..n {
            let w = ex_slice[idx] * eyz;
            v_slice[idx] += w * val;
            w_slice[idx] += w;
        }
    }
}

fn splat_gaussian_grid(
    v_grid: &mut [f32],
    mut w_grid: Option<&mut [f32]>,
    mut o_grid: Option<&mut [i32]>,
    vals: Option<&[f32]>,
    coords: &[f32],
    owners: Option<&[i32]>,
    indices: Option<&[usize]>,
    count: usize,
    org_x: f64,
    org_y: f64,
    org_z: f64,
    h: f64,
    nx: usize,
    ny: usize,
    nz: usize,
    pad_bound: usize,
    sigma: f64,
    cut: f64,
    scratch: &mut SplatScratch,
) {
    let cut2 = cut * cut;
    let inv_h = 1.0 / h;
    let inv2s2 = 1.0 / (2.0 * sigma * sigma);
    let rc = (cut * inv_h).ceil() as isize;
    let need = (rc as usize) * 2 + 3;
    scratch.ensure(need);

    let nxy = nx * ny;
    let i_max = (nx - 1 - pad_bound) as isize;
    let j_max = (ny - 1 - pad_bound) as isize;
    let k_max = (nz - 1 - pad_bound) as isize;
    let pad_i = pad_bound as isize;
    let mode = if o_grid.is_some() && w_grid.is_some() {
        1u8
    } else if w_grid.is_some() && vals.is_some() {
        2u8
    } else {
        0u8
    };

    for a in 0..count {
        let src_idx = if let Some(idxs) = indices { idxs[a] } else { a };
        let mut val = 0.0f32;
        if mode == 2 {
            let vf = vals.unwrap()[src_idx] as f64;
            if !vf.is_finite() {
                continue;
            }
            val = vf.clamp(-1e30, 1e30) as f32;
        }
        let p3 = src_idx * 3;
        let x = coords[p3] as f64;
        let y = coords[p3 + 1] as f64;
        let z = coords[p3 + 2] as f64;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            continue;
        }
        let own = if mode == 1 {
            if let Some(owns) = owners {
                owns[src_idx]
            } else {
                -1
            }
        } else {
            -1
        };

        let ci = js_round((x - org_x) * inv_h) as isize;
        let cj = js_round((y - org_y) * inv_h) as isize;
        let ck = js_round((z - org_z) * inv_h) as isize;
        let k0 = pad_i.max(ck - rc);
        let k1 = k_max.min(ck + rc);
        let j0 = pad_i.max(cj - rc);
        let j1 = j_max.min(cj + rc);
        let i0 = pad_i.max(ci - rc);
        let i1 = i_max.min(ci + rc);
        if k0 > k1 || j0 > j1 || i0 > i1 {
            continue;
        }

        fill_gaussian_axis_1d(
            &mut scratch.ez,
            Some(&mut scratch.dz2),
            z,
            org_z,
            h,
            inv2s2,
            k0 as usize,
            k1 as usize,
        );
        fill_gaussian_axis_1d(
            &mut scratch.ey,
            Some(&mut scratch.dy2),
            y,
            org_y,
            h,
            inv2s2,
            j0 as usize,
            j1 as usize,
        );
        fill_gaussian_axis_1d(
            &mut scratch.ex,
            None,
            x,
            org_x,
            h,
            inv2s2,
            i0 as usize,
            i1 as usize,
        );

        for k in k0..=k1 {
            let k_rel = (k - k0) as usize;
            let dz2 = scratch.dz2[k_rel] as f64;
            if dz2 >= cut2 {
                continue;
            }
            let ez = scratch.ez[k_rel];
            let k_off = (k as usize) * nxy;
            for j in j0..=j1 {
                let j_rel = (j - j0) as usize;
                let dyz2 = (scratch.dy2[j_rel] as f64) + dz2;
                if dyz2 >= cut2 {
                    continue;
                }
                let eyz = ((ez as f64) * (scratch.ey[j_rel] as f64)) as f32;
                let rx = (cut2 - dyz2).sqrt();
                let mut i_start = i0.max(((x - rx - org_x) * inv_h).floor() as isize);
                let mut i_end = i1.min(((x + rx - org_x) * inv_h).ceil() as isize);
                while i_start <= i_end {
                    let dx = org_x + (i_start as f64) * h - x;
                    if dx * dx + dyz2 < cut2 {
                        break;
                    }
                    i_start += 1;
                }
                while i_end >= i_start {
                    let dx = org_x + (i_end as f64) * h - x;
                    if dx * dx + dyz2 < cut2 {
                        break;
                    }
                    i_end -= 1;
                }
                if i_start > i_end {
                    continue;
                }
                let q0 = (i_start as usize) + nx * (j as usize) + k_off;
                let span = (i_end - i_start + 1) as usize;
                let e_idx = (i_start - i0) as usize;
                let ex_slice = &scratch.ex[e_idx..e_idx + span];
                match mode {
                    1 => {
                        let w_ref = w_grid.as_deref_mut().unwrap();
                        let o_ref = o_grid.as_deref_mut().unwrap();
                        splat_row_mode1(
                            &mut v_grid[q0..q0 + span],
                            &mut w_ref[q0..q0 + span],
                            &mut o_ref[q0..q0 + span],
                            ex_slice,
                            eyz,
                            own,
                        );
                    }
                    2 => {
                        let w_ref = w_grid.as_deref_mut().unwrap();
                        splat_row_mode2(
                            &mut v_grid[q0..q0 + span],
                            &mut w_ref[q0..q0 + span],
                            ex_slice,
                            eyz,
                            val,
                        );
                    }
                    _ => {
                        splat_row_mode0(&mut v_grid[q0..q0 + span], ex_slice, eyz);
                    }
                }
            }
        }
    }
}

#[inline(always)]
fn trilinear_sample(
    arr: &[f32],
    nx: usize,
    nxy: usize,
    max_x: f64,
    max_y: f64,
    max_z: f64,
    org_x: f64,
    org_y: f64,
    org_z: f64,
    inv_hx: f64,
    inv_hy: f64,
    inv_hz: f64,
    x: f64,
    y: f64,
    z: f64,
) -> f64 {
    let mut fx = (x - org_x) * inv_hx;
    if fx < 0.0 {
        fx = 0.0;
    } else if fx > max_x {
        fx = max_x;
    }
    let mut fy = (y - org_y) * inv_hy;
    if fy < 0.0 {
        fy = 0.0;
    } else if fy > max_y {
        fy = max_y;
    }
    let mut fz = (z - org_z) * inv_hz;
    if fz < 0.0 {
        fz = 0.0;
    } else if fz > max_z {
        fz = max_z;
    }
    let ii = fx as usize;
    let jj = fy as usize;
    let kk = fz as usize;
    let u = fx - (ii as f64);
    let v = fy - (jj as f64);
    let w = fz - (kk as f64);
    let q = ii + nx * jj + kk * nxy;
    let qn = q + nx;
    let qz = q + nxy;
    let qzn = qz + nx;
    let v00 = arr[q] as f64;
    let v10 = arr[qn] as f64;
    let v01 = arr[qz] as f64;
    let v11 = arr[qzn] as f64;
    let c00 = v00 + ((arr[q + 1] as f64) - v00) * u;
    let c10 = v10 + ((arr[qn + 1] as f64) - v10) * u;
    let c01 = v01 + ((arr[qz + 1] as f64) - v01) * u;
    let c11 = v11 + ((arr[qzn + 1] as f64) - v11) * u;
    let c0 = c00 + (c10 - c00) * v;
    c0 + (c01 + (c11 - c01) * v - c0) * w
}

#[inline(always)]
fn eval_cone(
    cone: &ConeSpec,
    vx: f64,
    vy: f64,
    vz: f64,
    gx: f64,
    gy: f64,
    gz: f64,
    ux: f64,
    uy: f64,
    uz: f64,
    wx: f64,
    wy: f64,
    wz: f64,
    v_grid: &[f32],
    nx: usize,
    nxy: usize,
    max_x: f64,
    max_y: f64,
    max_z: f64,
    org_x: f64,
    org_y: f64,
    org_z: f64,
    inv_hx: f64,
    inv_hy: f64,
    inv_hz: f64,
    inv_iso: f64,
) -> f64 {
    let d = cone.dist;
    let cc = cone.cc;
    let mut acc = trilinear_sample(
        v_grid,
        nx,
        nxy,
        max_x,
        max_y,
        max_z,
        org_x,
        org_y,
        org_z,
        inv_hx,
        inv_hy,
        inv_hz,
        vx + gx * d,
        vy + gy * d,
        vz + gz * d,
    ) * inv_iso;
    if acc > 1.0 {
        acc = 1.0;
    }
    let gx_c = gx * cc;
    let gy_c = gy * cc;
    let gz_c = gz * cc;
    let n_pts = cone.dirs.len() / 2;
    for q in 0..n_pts {
        let ca = cone.dirs[q * 2];
        let sa = cone.dirs[q * 2 + 1];
        let dx = gx_c + ux * ca + wx * sa;
        let dy = gy_c + uy * ca + wy * sa;
        let dz = gz_c + uz * ca + wz * sa;
        let mut s = trilinear_sample(
            v_grid,
            nx,
            nxy,
            max_x,
            max_y,
            max_z,
            org_x,
            org_y,
            org_z,
            inv_hx,
            inv_hy,
            inv_hz,
            vx + dx * d,
            vy + dy * d,
            vz + dz * d,
        ) * inv_iso;
        if s > 1.0 {
            s = 1.0;
        }
        acc += s;
    }
    acc * cone.inv_den
}

struct AoContext<'a> {
    c_grid: Option<&'a [f32]>,
    cnx: usize,
    cnxy: usize,
    c_max_x: f64,
    c_max_y: f64,
    c_max_z: f64,
    corg_x: f64,
    corg_y: f64,
    corg_z: f64,
    inv_ch: f64,
    inv_c_full: f64,
    inv_iso: f64,
    d1: f64,
    d2: f64,
    soft_probe: bool,
    near_cones: &'a [ConeSpec; 2],
    far_cones: &'a [ConeSpec; 3],
}

const SN_CORNER: [[f64; 3]; 8] = [
    [0.0, 0.0, 0.0],
    [1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [1.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [1.0, 0.0, 1.0],
    [0.0, 1.0, 1.0],
    [1.0, 1.0, 1.0],
];

const SN_EDGES: [[usize; 2]; 12] = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
];

fn extract_surfacenets_pass(
    v_grid: &[f32],
    nx: usize,
    ny: usize,
    nz: usize,
    org_x: f64,
    org_y: f64,
    org_z: f64,
    hx: f64,
    hy: f64,
    hz: f64,
    iso: f64,
    sign_mul: f64,
    w_grid: Option<&[f32]>,
    o_grid: Option<&[i32]>,
    fixed_owner: i32,
    grad_ex: f64,
    grad_ey: f64,
    grad_ez: f64,
    ao_ctx: Option<&AoContext<'_>>,
    ob: &mut OutBuffers,
) {
    if nx < 3 || ny < 3 || nz < 3 {
        return;
    }
    let nxy = nx * ny;
    let inv_hx = 1.0 / hx;
    let inv_hy = 1.0 / hy;
    let inv_hz = 1.0 / hz;
    let max_x = (nx as f64) - 1.001;
    let max_y = (ny as f64) - 1.001;
    let max_z = (nz as f64) - 1.001;

    let cnx1 = nx - 1;
    let cny1 = ny - 1;
    let cnxy1 = cnx1 * cny1;
    let mut cell_vert = vec![-1i32; cnx1 * cny1 * (nz - 1)];
    let pass_base = ob.v_count as i32;

    let act_est = (nx * ny + ny * nz + nx * nz).max(256);
    let mut act_i = Vec::<usize>::with_capacity(act_est);
    let mut act_j = Vec::<usize>::with_capacity(act_est);
    let mut act_k = Vec::<usize>::with_capacity(act_est);
    let mut act_c = Vec::<usize>::with_capacity(act_est);
    let mut act_q = Vec::<usize>::with_capacity(act_est);

    let pos_sign = sign_mul > 0.0;
    let has_ow = w_grid.is_some() && o_grid.is_some();
    let w_slice = w_grid.unwrap_or(&[]);
    let o_slice = o_grid.unwrap_or(&[]);

    let mut sn_val = [0.0f64; 8];

    for k in 0..(nz - 1) {
        let k_off = k * nxy;
        let ck_off = k * cnxy1;
        for j in 0..(ny - 1) {
            let row_off = j * nx + k_off;
            let cj_off = j * cnx1 + ck_off;
            for i in 0..(nx - 1) {
                let q0 = i + row_off;
                let q1 = q0 + 1;
                let q2 = q0 + nx;
                let q3 = q2 + 1;
                let q4 = q0 + nxy;
                let q5 = q4 + 1;
                let q6 = q4 + nx;
                let q7 = q6 + 1;

                let s0 = v_grid[q0] as f64;
                let s1 = v_grid[q1] as f64;
                let s2 = v_grid[q2] as f64;
                let s3 = v_grid[q3] as f64;
                let s4 = v_grid[q4] as f64;
                let s5 = v_grid[q5] as f64;
                let s6 = v_grid[q6] as f64;
                let s7 = v_grid[q7] as f64;

                let mask: u8 = if pos_sign {
                    ((s0 > iso) as u8)
                        | (((s1 > iso) as u8) << 1)
                        | (((s2 > iso) as u8) << 2)
                        | (((s3 > iso) as u8) << 3)
                        | (((s4 > iso) as u8) << 4)
                        | (((s5 > iso) as u8) << 5)
                        | (((s6 > iso) as u8) << 6)
                        | (((s7 > iso) as u8) << 7)
                } else {
                    ((s0 < iso) as u8)
                        | (((s1 < iso) as u8) << 1)
                        | (((s2 < iso) as u8) << 2)
                        | (((s3 < iso) as u8) << 3)
                        | (((s4 < iso) as u8) << 4)
                        | (((s5 < iso) as u8) << 5)
                        | (((s6 < iso) as u8) << 6)
                        | (((s7 < iso) as u8) << 7)
                };
                if mask == 0 || mask == 255 {
                    continue;
                }

                sn_val[0] = (s0 - iso) * sign_mul;
                sn_val[1] = (s1 - iso) * sign_mul;
                sn_val[2] = (s2 - iso) * sign_mul;
                sn_val[3] = (s3 - iso) * sign_mul;
                sn_val[4] = (s4 - iso) * sign_mul;
                sn_val[5] = (s5 - iso) * sign_mul;
                sn_val[6] = (s6 - iso) * sign_mul;
                sn_val[7] = (s7 - iso) * sign_mul;

                let mut best_res = fixed_owner;
                if has_ow {
                    let qs = [q0, q1, q2, q3, q4, q5, q6, q7];
                    let mut best_w = -1.0f32;
                    for &qc in &qs {
                        let oc = o_slice[qc];
                        if oc >= 0 {
                            let wq = w_slice[qc];
                            if wq > best_w {
                                best_w = wq;
                                best_res = oc;
                            }
                        }
                    }
                }

                let mut sx = 0.0f64;
                let mut sy = 0.0f64;
                let mut sz = 0.0f64;
                let mut en = 0usize;
                for ed in &SN_EDGES {
                    let ea = ed[0];
                    let eb = ed[1];
                    let va = sn_val[ea];
                    let vb = sn_val[eb];
                    if (va > 0.0) == (vb > 0.0) {
                        continue;
                    }
                    let t = va / (va - vb);
                    let ca = SN_CORNER[ea];
                    let cb = SN_CORNER[eb];
                    sx += ca[0] + (cb[0] - ca[0]) * t;
                    sy += ca[1] + (cb[1] - ca[1]) * t;
                    sz += ca[2] + (cb[2] - ca[2]) * t;
                    en += 1;
                }
                if en == 0 {
                    continue;
                }
                let inv_en = 1.0 / (en as f64);
                let vx = org_x + ((i as f64) + sx * inv_en) * hx;
                let vy = org_y + ((j as f64) + sy * inv_en) * hy;
                let vz = org_z + ((k as f64) + sz * inv_en) * hz;

                let mut gx = (trilinear_sample(
                    v_grid, nx, nxy, max_x, max_y, max_z, org_x, org_y, org_z, inv_hx, inv_hy,
                    inv_hz, vx - grad_ex, vy, vz,
                ) - trilinear_sample(
                    v_grid, nx, nxy, max_x, max_y, max_z, org_x, org_y, org_z, inv_hx, inv_hy,
                    inv_hz, vx + grad_ex, vy, vz,
                )) * sign_mul;
                let mut gy = (trilinear_sample(
                    v_grid, nx, nxy, max_x, max_y, max_z, org_x, org_y, org_z, inv_hx, inv_hy,
                    inv_hz, vx, vy - grad_ey, vz,
                ) - trilinear_sample(
                    v_grid, nx, nxy, max_x, max_y, max_z, org_x, org_y, org_z, inv_hx, inv_hy,
                    inv_hz, vx, vy + grad_ey, vz,
                )) * sign_mul;
                let mut gz = (trilinear_sample(
                    v_grid, nx, nxy, max_x, max_y, max_z, org_x, org_y, org_z, inv_hx, inv_hy,
                    inv_hz, vx, vy, vz - grad_ez,
                ) - trilinear_sample(
                    v_grid, nx, nxy, max_x, max_y, max_z, org_x, org_y, org_z, inv_hx, inv_hy,
                    inv_hz, vx, vy, vz + grad_ez,
                )) * sign_mul;

                let mut gl = (gx * gx + gy * gy + gz * gz).sqrt();
                if gl == 0.0 {
                    gl = 1.0;
                }
                let inv_gl = 1.0 / gl;
                gx *= inv_gl;
                gy *= inv_gl;
                gz *= inv_gl;

                let mut near = 0.30f64;
                let mut far = 0.25f64;
                let mut wide = 0.0f64;
                if let Some(ao) = ao_ctx {
                    if ao.soft_probe {
                        let (mut ux, mut uy, mut uz) = if gz.abs() > 0.9 {
                            (0.0, gz, -gy)
                        } else {
                            (gy, -gx, 0.0)
                        };
                        let mut ul = (ux * ux + uy * uy + uz * uz).sqrt();
                        if ul == 0.0 {
                            ul = 1.0;
                        }
                        let inv_ul = 1.0 / ul;
                        ux *= inv_ul;
                        uy *= inv_ul;
                        uz *= inv_ul;
                        let wx = gy * uz - gz * uy;
                        let wy = gz * ux - gx * uz;
                        let wz = gx * uy - gy * ux;
                        near = 0.5
                            * (eval_cone(
                                &ao.near_cones[0],
                                vx,
                                vy,
                                vz,
                                gx,
                                gy,
                                gz,
                                ux,
                                uy,
                                uz,
                                wx,
                                wy,
                                wz,
                                v_grid,
                                nx,
                                nxy,
                                max_x,
                                max_y,
                                max_z,
                                org_x,
                                org_y,
                                org_z,
                                inv_hx,
                                inv_hy,
                                inv_hz,
                                ao.inv_iso,
                            ) + eval_cone(
                                &ao.near_cones[1],
                                vx,
                                vy,
                                vz,
                                gx,
                                gy,
                                gz,
                                ux,
                                uy,
                                uz,
                                wx,
                                wy,
                                wz,
                                v_grid,
                                nx,
                                nxy,
                                max_x,
                                max_y,
                                max_z,
                                org_x,
                                org_y,
                                org_z,
                                inv_hx,
                                inv_hy,
                                inv_hz,
                                ao.inv_iso,
                            ));
                        far = (eval_cone(
                            &ao.far_cones[0],
                            vx,
                            vy,
                            vz,
                            gx,
                            gy,
                            gz,
                            ux,
                            uy,
                            uz,
                            wx,
                            wy,
                            wz,
                            v_grid,
                            nx,
                            nxy,
                            max_x,
                            max_y,
                            max_z,
                            org_x,
                            org_y,
                            org_z,
                            inv_hx,
                            inv_hy,
                            inv_hz,
                            ao.inv_iso,
                        ) + eval_cone(
                            &ao.far_cones[1],
                            vx,
                            vy,
                            vz,
                            gx,
                            gy,
                            gz,
                            ux,
                            uy,
                            uz,
                            wx,
                            wy,
                            wz,
                            v_grid,
                            nx,
                            nxy,
                            max_x,
                            max_y,
                            max_z,
                            org_x,
                            org_y,
                            org_z,
                            inv_hx,
                            inv_hy,
                            inv_hz,
                            ao.inv_iso,
                        ) + eval_cone(
                            &ao.far_cones[2],
                            vx,
                            vy,
                            vz,
                            gx,
                            gy,
                            gz,
                            ux,
                            uy,
                            uz,
                            wx,
                            wy,
                            wz,
                            v_grid,
                            nx,
                            nxy,
                            max_x,
                            max_y,
                            max_z,
                            org_x,
                            org_y,
                            org_z,
                            inv_hx,
                            inv_hy,
                            inv_hz,
                            ao.inv_iso,
                        )) * (1.0 / 3.0);
                    } else {
                        near = trilinear_sample(
                            v_grid,
                            nx,
                            nxy,
                            max_x,
                            max_y,
                            max_z,
                            org_x,
                            org_y,
                            org_z,
                            inv_hx,
                            inv_hy,
                            inv_hz,
                            vx + gx * ao.d1,
                            vy + gy * ao.d1,
                            vz + gz * ao.d1,
                        ) * ao.inv_iso;
                        far = trilinear_sample(
                            v_grid,
                            nx,
                            nxy,
                            max_x,
                            max_y,
                            max_z,
                            org_x,
                            org_y,
                            org_z,
                            inv_hx,
                            inv_hy,
                            inv_hz,
                            vx + gx * ao.d2,
                            vy + gy * ao.d2,
                            vz + gz * ao.d2,
                        ) * ao.inv_iso;
                    }
                    wide = if let Some(cg) = ao.c_grid {
                        (trilinear_sample(
                            cg,
                            ao.cnx,
                            ao.cnxy,
                            ao.c_max_x,
                            ao.c_max_y,
                            ao.c_max_z,
                            ao.corg_x,
                            ao.corg_y,
                            ao.corg_z,
                            ao.inv_ch,
                            ao.inv_ch,
                            ao.inv_ch,
                            vx + gx * 5.0,
                            vy + gy * 5.0,
                            vz + gz * 5.0,
                        ) * ao.inv_c_full)
                            .min(1.0)
                    } else {
                        0.0
                    };
                }

                let vi = ob.v_count;
                ob.v_count += 1;
                let c_idx = i + cj_off;
                cell_vert[c_idx] = (vi as i32) - pass_base;
                act_i.push(i);
                act_j.push(j);
                act_k.push(k);
                act_c.push(c_idx);
                act_q.push(q0);

                ob.p_buf.push(vx as f32);
                ob.p_buf.push(vy as f32);
                ob.p_buf.push(vz as f32);
                ob.n_buf.push(gx as f32);
                ob.n_buf.push(gy as f32);
                ob.n_buf.push(gz as f32);
                ob.res_buf.push(best_res as f32);

                let e0 = js_round(near.clamp(0.0, 2.0) * 127.5).clamp(0.0, 255.0) as u8;
                let e1 = js_round(far.clamp(0.0, 2.0) * 127.5).clamp(0.0, 255.0) as u8;
                let e2 = js_round(wide.clamp(0.0, 1.0) * 255.0).clamp(0.0, 255.0) as u8;
                let e3 = if best_res >= 0 { 255u8 } else { 0u8 };
                ob.enc_buf.push(e0);
                ob.enc_buf.push(e1);
                ob.enc_buf.push(e2);
                ob.enc_buf.push(e3);
            }
        }
    }

    let emit_quad = |ob: &mut OutBuffers, a: i32, b: i32, c: i32, d: i32, flip: bool| {
        if a < 0 || b < 0 || c < 0 || d < 0 {
            return;
        }
        let a = (a + pass_base) as u32;
        let b = (b + pass_base) as u32;
        let c = (c + pass_base) as u32;
        let d = (d + pass_base) as u32;
        if flip {
            ob.idx_buf.extend_from_slice(&[a, c, b, a, d, c]);
        } else {
            ob.idx_buf.extend_from_slice(&[a, b, c, a, c, d]);
        }
        ob.i_count += 6;
    };

    for ai in 0..act_c.len() {
        let i = act_i[ai];
        let j = act_j[ai];
        let k = act_k[ai];
        let q0 = act_q[ai];
        let c0 = act_c[ai];
        let v0 = if pos_sign {
            (v_grid[q0] as f64) > iso
        } else {
            (v_grid[q0] as f64) < iso
        };
        let vx = if pos_sign {
            (v_grid[q0 + 1] as f64) > iso
        } else {
            (v_grid[q0 + 1] as f64) < iso
        };
        let vy = if pos_sign {
            (v_grid[q0 + nx] as f64) > iso
        } else {
            (v_grid[q0 + nx] as f64) < iso
        };
        let vz = if pos_sign {
            (v_grid[q0 + nxy] as f64) > iso
        } else {
            (v_grid[q0 + nxy] as f64) < iso
        };
        let v_self = cell_vert[c0];
        if j > 0 && k > 0 && v0 != vx {
            emit_quad(
                ob,
                cell_vert[c0 - cnx1 - cnxy1],
                cell_vert[c0 - cnxy1],
                v_self,
                cell_vert[c0 - cnx1],
                !v0,
            );
        }
        if i > 0 && k > 0 && v0 != vy {
            emit_quad(
                ob,
                cell_vert[c0 - 1 - cnxy1],
                cell_vert[c0 - cnxy1],
                v_self,
                cell_vert[c0 - 1],
                v0,
            );
        }
        if i > 0 && j > 0 && v0 != vz {
            emit_quad(
                ob,
                cell_vert[c0 - 1 - cnx1],
                cell_vert[c0 - cnx1],
                v_self,
                cell_vert[c0 - 1],
                !v0,
            );
        }
    }
}

fn finalize_surfacenets_mesh(state: &mut MesherState, raw_world: bool) -> u32 {
    let v_count = state.ob.v_count;
    let i_count = state.ob.i_count;
    if v_count == 0 || i_count == 0 {
        state.out_v_count = 0;
        state.out_i_count = 0;
        return 0;
    }

    state.out_pos.resize(v_count * 3, 0.0);
    state.out_normals_oct.resize(v_count * 2, 0);

    let mut cx = 0.0f64;
    let mut cy = 0.0f64;
    let mut cz = 0.0f64;
    let mut max_r2 = 0.0f64;

    if raw_world {
        state.out_pos[..v_count * 3].copy_from_slice(&state.ob.p_buf[..v_count * 3]);
    } else {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut min_z = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut max_z = f64::NEG_INFINITY;
        for i in 0..v_count {
            let o3 = i * 3;
            let x = state.ob.p_buf[o3] as f64;
            let y = state.ob.p_buf[o3 + 1] as f64;
            let z = state.ob.p_buf[o3 + 2] as f64;
            if x < min_x {
                min_x = x;
            }
            if x > max_x {
                max_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if y > max_y {
                max_y = y;
            }
            if z < min_z {
                min_z = z;
            }
            if z > max_z {
                max_z = z;
            }
        }
        cx = 0.5 * (min_x + max_x);
        cy = 0.5 * (min_y + max_y);
        cz = 0.5 * (min_z + max_z);
        for i in 0..v_count {
            let o3 = i * 3;
            let x = (state.ob.p_buf[o3] as f64) - cx;
            let y = (state.ob.p_buf[o3 + 1] as f64) - cy;
            let z = (state.ob.p_buf[o3 + 2] as f64) - cz;
            state.out_pos[o3] = x as f32;
            state.out_pos[o3 + 1] = y as f32;
            state.out_pos[o3 + 2] = z as f32;
            let d2 = x * x + y * y + z * z;
            if d2 > max_r2 {
                max_r2 = d2;
            }
        }
    }

    for i in 0..v_count {
        let o3 = i * 3;
        let o2 = i * 2;
        let nx = state.ob.n_buf[o3] as f64;
        let ny = state.ob.n_buf[o3 + 1] as f64;
        let nz = state.ob.n_buf[o3 + 2] as f64;
        let l1 = nx.abs() + ny.abs() + nz.abs();
        let inv_l1 = if l1 == 0.0 { 1.0 } else { 1.0 / l1 };
        let mut ox = nx * inv_l1;
        let mut oy = ny * inv_l1;
        if nz < 0.0 {
            let ax = ox;
            let ay = oy;
            ox = (1.0 - ay.abs()) * if ax >= 0.0 { 1.0 } else { -1.0 };
            oy = (1.0 - ax.abs()) * if ay >= 0.0 { 1.0 } else { -1.0 };
        }
        state.out_normals_oct[o2] = js_round(ox.clamp(-1.0, 1.0) * 32767.0) as i16;
        state.out_normals_oct[o2 + 1] = js_round(oy.clamp(-1.0, 1.0) * 32767.0) as i16;
    }

    state.out_enc.clear();
    state.out_enc.extend_from_slice(&state.ob.enc_buf[..v_count * 4]);
    state.out_res.clear();
    state.out_res.extend_from_slice(&state.ob.res_buf[..v_count]);

    if v_count < 65535 {
        state.out_index_bits = 16;
        state.out_idx_u16.resize(i_count, 0);
        for i in 0..i_count {
            state.out_idx_u16[i] = state.ob.idx_buf[i] as u16;
        }
    } else {
        state.out_index_bits = 32;
        state.out_idx_u32.resize(i_count, 0);
        state.out_idx_u32[..i_count].copy_from_slice(&state.ob.idx_buf[..i_count]);
    }

    state.out_v_count = v_count;
    state.out_i_count = i_count;
    state.out_cx = cx;
    state.out_cy = cy;
    state.out_cz = cz;
    state.out_radius = max_r2.sqrt();
    1
}

#[no_mangle]
pub extern "C" fn build_gaussian_surface_wasm(
    total_atoms: usize,
    has_owners: u32,
    has_chains: u32,
    n_residues: i32,
    sigma_in: f64,
    iso_in: f64,
    spacing_in: f64,
    max_points_in: usize,
    adapt_small: u32,
    soft_probe: u32,
    ca_only: u32,
    raw_world: u32,
) -> u32 {
    if total_atoms == 0 {
        return 0;
    }
    let state = unsafe { &mut STATE };
    state.ensure_cones();

    let o_sigma = sigma_in.max(0.4);
    let o_iso = iso_in.max(0.05);
    let o_spacing = spacing_in.max(0.25);
    let max_points = max_points_in.clamp(4096, 20_000_000);
    let ca_flag = ca_only != 0;
    let small = if adapt_small != 0 && !ca_flag {
        (((300 - n_residues) as f64) / 200.0).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let shrink = 1.0 - 0.36 * small;
    let base_sigma = if ca_flag {
        o_sigma.max(3.3)
    } else {
        o_sigma * shrink
    };
    let iso = o_iso * shrink.powf(2.2);

    // Group valid atoms by chain ID in first-seen order.
    let mut chain_ids: Vec<u32> = Vec::new();
    let mut chain_atoms: Vec<Vec<usize>> = Vec::new();
    for a in 0..total_atoms {
        let p3 = a * 3;
        let x = state.in_coords[p3];
        let y = state.in_coords[p3 + 1];
        let z = state.in_coords[p3 + 2];
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            continue;
        }
        let cid = if has_chains != 0 { state.in_chains[a] } else { 0 };
        if let Some(pos) = chain_ids.iter().position(|&c| c == cid) {
            chain_atoms[pos].push(a);
        } else {
            chain_ids.push(cid);
            chain_atoms.push(vec![a]);
        }
    }
    if chain_atoms.is_empty() {
        return 0;
    }

    state.ob.reset();
    let init_cap = (total_atoms * 4).clamp(4096, 262_144);
    if state.ob.p_buf.capacity() < init_cap * 3 {
        state.ob = OutBuffers::new(init_cap);
    }

    let coords_slice = &state.in_coords[..total_atoms * 3];
    let owners_opt = if has_owners != 0 {
        Some(&state.in_owners[..total_atoms])
    } else {
        None
    };

    for atom_indices in &chain_atoms {
        let n_atoms = atom_indices.len();
        if n_atoms == 0 {
            continue;
        }
        let mut lo_x = f64::INFINITY;
        let mut lo_y = f64::INFINITY;
        let mut lo_z = f64::INFINITY;
        let mut hi_x = f64::NEG_INFINITY;
        let mut hi_y = f64::NEG_INFINITY;
        let mut hi_z = f64::NEG_INFINITY;
        for &a in atom_indices {
            let idx = a * 3;
            let x = coords_slice[idx] as f64;
            let y = coords_slice[idx + 1] as f64;
            let z = coords_slice[idx + 2] as f64;
            if x < lo_x {
                lo_x = x;
            }
            if x > hi_x {
                hi_x = x;
            }
            if y < lo_y {
                lo_y = y;
            }
            if y > hi_y {
                hi_y = y;
            }
            if z < lo_z {
                lo_z = z;
            }
            if z > hi_z {
                hi_z = z;
            }
        }

        let mut sigma = base_sigma;
        let mut cut = 3.5 * sigma;
        let mut h = o_spacing;
        let count_pts = |hh: f64, c: f64| -> f64 {
            (((hi_x - lo_x + 2.0 * (c + 2.0 * hh)) / hh).ceil() + 1.0)
                * (((hi_y - lo_y + 2.0 * (c + 2.0 * hh)) / hh).ceil() + 1.0)
                * (((hi_z - lo_z + 2.0 * (c + 2.0 * hh)) / hh).ceil() + 1.0)
        };
        let max_pts_f = max_points as f64;
        for _ in 0..64 {
            if count_pts(h, cut) <= max_pts_f {
                break;
            }
            h *= 1.15;
        }
        if h > 0.95 * sigma {
            sigma = sigma.max(h * 1.08);
            cut = 3.5 * sigma;
            for _ in 0..64 {
                if count_pts(h, cut) <= max_pts_f {
                    break;
                }
                h *= 1.15;
                sigma = base_sigma.max(h * 1.08);
                cut = 3.5 * sigma;
            }
        }
        if count_pts(h, cut) > max_pts_f {
            continue;
        }

        let nx = (((hi_x - lo_x + 2.0 * (cut + 2.0 * h)) / h).ceil() as usize) + 1;
        let ny = (((hi_y - lo_y + 2.0 * (cut + 2.0 * h)) / h).ceil() as usize) + 1;
        let nz = (((hi_z - lo_z + 2.0 * (cut + 2.0 * h)) / h).ceil() as usize) + 1;
        let org_x = lo_x - cut - 2.0 * h;
        let org_y = lo_y - cut - 2.0 * h;
        let org_z = lo_z - cut - 2.0 * h;
        let total_grid = nx * ny * nz;

        let mut v_grid = vec![0.0f32; total_grid];
        let mut w_grid = vec![0.0f32; total_grid];
        let mut o_grid = vec![-1i32; total_grid];

        splat_gaussian_grid(
            &mut v_grid,
            Some(&mut w_grid),
            Some(&mut o_grid),
            None,
            coords_slice,
            owners_opt,
            Some(atom_indices),
            n_atoms,
            org_x,
            org_y,
            org_z,
            h,
            nx,
            ny,
            nz,
            0,
            sigma,
            cut,
            &mut state.scratch,
        );

        let mut ch = 3.0f64;
        let mut cs = 4.0f64;
        let mut ccut = 2.5 * cs;
        let coarse_cap = max_points.min(500_000);
        let coarse_cap_f = coarse_cap as f64;
        let coarse_pts = |c_step: f64, c_pad: f64| -> f64 {
            (((hi_x - lo_x + 2.0 * (c_pad + c_step)) / c_step).ceil() + 2.0)
                * (((hi_y - lo_y + 2.0 * (c_pad + c_step)) / c_step).ceil() + 2.0)
                * (((hi_z - lo_z + 2.0 * (c_pad + c_step)) / c_step).ceil() + 2.0)
        };
        for _ in 0..64 {
            if coarse_pts(ch, ccut) <= coarse_cap_f {
                break;
            }
            ch *= 1.25;
            cs = 4.0f64.max(ch * 1.2);
            ccut = 2.5 * cs;
        }
        let cnx = (((hi_x - lo_x + 2.0 * (ccut + ch)) / ch).ceil() as usize) + 2;
        let cny = (((hi_y - lo_y + 2.0 * (ccut + ch)) / ch).ceil() as usize) + 2;
        let cnz = (((hi_z - lo_z + 2.0 * (ccut + ch)) / ch).ceil() as usize) + 2;
        let corg_x = lo_x - ccut - ch;
        let corg_y = lo_y - ccut - ch;
        let corg_z = lo_z - ccut - ch;
        let c_total = cnx * cny * cnz;
        let c_grid = if c_total <= coarse_cap {
            let mut cg = vec![0.0f32; c_total];
            splat_gaussian_grid(
                &mut cg,
                None,
                None,
                None,
                coords_slice,
                None,
                Some(atom_indices),
                n_atoms,
                corg_x,
                corg_y,
                corg_z,
                ch,
                cnx,
                cny,
                cnz,
                0,
                cs,
                ccut,
                &mut state.scratch,
            );
            Some(cg)
        } else {
            None
        };

        let c_full = 0.09 * (2.0 * PI * cs * cs).powf(1.5);
        let grad_e = (h * 0.75).min(sigma * 0.65);
        let ao_ctx = AoContext {
            c_grid: c_grid.as_deref(),
            cnx,
            cnxy: cnx * cny,
            c_max_x: (cnx as f64) - 1.001,
            c_max_y: (cny as f64) - 1.001,
            c_max_z: (cnz as f64) - 1.001,
            corg_x,
            corg_y,
            corg_z,
            inv_ch: 1.0 / ch,
            inv_c_full: 1.0 / c_full,
            inv_iso: 1.0 / iso,
            d1: 1.3f64.max(1.257 * sigma),
            d2: 3.0f64.max(2.571 * sigma),
            soft_probe: soft_probe != 0,
            near_cones: state.near_cones.as_ref().unwrap(),
            far_cones: state.far_cones.as_ref().unwrap(),
        };

        extract_surfacenets_pass(
            &v_grid,
            nx,
            ny,
            nz,
            org_x,
            org_y,
            org_z,
            h,
            h,
            h,
            iso,
            1.0,
            Some(&w_grid),
            Some(&o_grid),
            -1,
            grad_e,
            grad_e,
            grad_e,
            Some(&ao_ctx),
            &mut state.ob,
        );
    }

    finalize_surfacenets_mesh(state, raw_world != 0)
}

fn estimate_point_lattice_spacing(pts: &[f32], n_pts: usize) -> f64 {
    let sample = n_pts.min(600);
    let step = (n_pts / sample).max(1);
    let mut hist: Vec<(i32, u32)> = Vec::new();
    let mut prev_x = f64::NAN;
    let mut prev_y = f64::NAN;
    let mut prev_z = f64::NAN;
    let mut i = 0usize;
    while i < n_pts {
        let p = i * 3;
        let x = pts[p] as f64;
        let y = pts[p + 1] as f64;
        let z = pts[p + 2] as f64;
        if x.is_finite() && y.is_finite() && z.is_finite() {
            if prev_x.is_finite() {
                for d in [(x - prev_x).abs(), (y - prev_y).abs(), (z - prev_z).abs()] {
                    if (0.3..=3.5).contains(&d) {
                        let q_key = js_round(d * 20.0) as i32;
                        if let Some(slot) = hist.iter_mut().find(|entry| entry.0 == q_key) {
                            slot.1 += 1;
                        } else {
                            hist.push((q_key, 1));
                        }
                    }
                }
            }
            prev_x = x;
            prev_y = y;
            prev_z = z;
        }
        i += step;
    }
    let mut best_q = 1.2f64;
    let mut best_c = 0u32;
    for &(qk, c) in &hist {
        if c > best_c {
            best_c = c;
            best_q = (qk as f64) / 20.0;
        }
    }
    best_q
}

fn smooth_field_3d(mut a: Vec<f32>, nx: usize, ny: usize, nz: usize, passes: usize) -> Vec<f32> {
    let mut b = vec![0.0f32; a.len()];
    let nxy = nx * ny;
    for _ in 0..passes {
        b.copy_from_slice(&a);
        for k in 1..(nz - 1) {
            let k_off = k * nxy;
            for j in 1..(ny - 1) {
                let j_off = j * nx + k_off;
                for i in 1..(nx - 1) {
                    let q = i + j_off;
                    let s = (a[q] as f64) * 6.0
                        + (a[q - 1] as f64)
                        + (a[q + 1] as f64)
                        + (a[q - nx] as f64)
                        + (a[q + nx] as f64)
                        + (a[q - nxy] as f64)
                        + (a[q + nxy] as f64);
                    b[q] = (s * (1.0 / 12.0)) as f32;
                }
            }
        }
        core::mem::swap(&mut a, &mut b);
    }
    a
}

#[no_mangle]
pub extern "C" fn build_scalar_isosurface_points_wasm(
    n_pts: usize,
    iso_raw: f64,
    sign_mode: i32,
    spacing_in: f64,
    splat_radius_in: f64,
    smooth_passes: i32,
    max_points_in: usize,
    pos_owner: i32,
    neg_owner: i32,
) -> u32 {
    if n_pts == 0 || !iso_raw.is_finite() {
        return 0;
    }
    let max_points = max_points_in.clamp(4096, 20_000_000);
    let state = unsafe { &mut STATE };
    let pts = &state.in_coords[..n_pts * 3];
    let vals = &state.in_vals[..n_pts];

    let mut lo_x = f64::INFINITY;
    let mut lo_y = f64::INFINITY;
    let mut lo_z = f64::INFINITY;
    let mut hi_x = f64::NEG_INFINITY;
    let mut hi_y = f64::NEG_INFINITY;
    let mut hi_z = f64::NEG_INFINITY;
    let mut finite_n = 0usize;
    for i in 0..n_pts {
        let v = vals[i] as f64;
        let p3 = i * 3;
        let x = pts[p3] as f64;
        let y = pts[p3 + 1] as f64;
        let z = pts[p3 + 2] as f64;
        if !v.is_finite() || !x.is_finite() || !y.is_finite() || !z.is_finite() {
            continue;
        }
        finite_n += 1;
        if x < lo_x {
            lo_x = x;
        }
        if x > hi_x {
            hi_x = x;
        }
        if y < lo_y {
            lo_y = y;
        }
        if y > hi_y {
            hi_y = y;
        }
        if z < lo_z {
            lo_z = z;
        }
        if z > hi_z {
            hi_z = z;
        }
    }
    if finite_n == 0 {
        return 0;
    }

    let mut h = if spacing_in > 0.1 {
        spacing_in
    } else {
        estimate_point_lattice_spacing(pts, n_pts)
    };
    h = h.clamp(0.3, 4.0);
    let mut sigma = if splat_radius_in > 0.1 {
        splat_radius_in
    } else {
        0.55f64.max(0.88 * h)
    };
    let mut cut = 2.4 * sigma;
    let max_pts_f = max_points as f64;
    let count_pts = |hh: f64, pad: f64| -> f64 {
        (((hi_x - lo_x + 2.0 * (pad + 2.0 * hh)) / hh).ceil() + 2.0)
            * (((hi_y - lo_y + 2.0 * (pad + 2.0 * hh)) / hh).ceil() + 2.0)
            * (((hi_z - lo_z + 2.0 * (pad + 2.0 * hh)) / hh).ceil() + 2.0)
    };
    for _ in 0..64 {
        if count_pts(h, cut) <= max_pts_f {
            break;
        }
        h *= 1.15;
        sigma = sigma.max(0.88 * h);
        cut = 2.4 * sigma;
    }
    if count_pts(h, cut) > max_pts_f {
        return 0;
    }

    let org_x = lo_x - cut - 2.0 * h;
    let org_y = lo_y - cut - 2.0 * h;
    let org_z = lo_z - cut - 2.0 * h;
    let nx = (((hi_x - lo_x + 2.0 * (cut + 2.0 * h)) / h).ceil() as usize) + 2;
    let ny = (((hi_y - lo_y + 2.0 * (cut + 2.0 * h)) / h).ceil() as usize) + 2;
    let nz = (((hi_z - lo_z + 2.0 * (cut + 2.0 * h)) / h).ceil() as usize) + 2;
    let total = nx * ny * nz;
    let mut v_grid = vec![0.0f32; total];
    let mut w_grid = vec![0.0f32; total];

    splat_gaussian_grid(
        &mut v_grid,
        Some(&mut w_grid),
        None,
        Some(vals),
        pts,
        None,
        None,
        n_pts,
        org_x,
        org_y,
        org_z,
        h,
        nx,
        ny,
        nz,
        1,
        sigma,
        cut,
        &mut state.scratch,
    );

    for q in 0..total {
        let w = w_grid[q] as f64;
        if w > 1e-4 {
            let env = if w < 0.45 { w / 0.45 } else { 1.0 };
            v_grid[q] = (((v_grid[q] as f64) / w) * env) as f32;
        }
    }

    let sm = smooth_passes.clamp(0, 4) as usize;
    if sm > 0 {
        v_grid = smooth_field_3d(v_grid, nx, ny, nz, sm);
    }

    state.ob.reset();
    let abs_iso = if iso_raw.abs() > 0.0 {
        iso_raw.abs()
    } else {
        1e-5
    };
    let ge = h * 0.75;
    if sign_mode == 0 {
        extract_surfacenets_pass(
            &v_grid, nx, ny, nz, org_x, org_y, org_z, h, h, h, abs_iso, 1.0, None, None,
            pos_owner, ge, ge, ge, None, &mut state.ob,
        );
        extract_surfacenets_pass(
            &v_grid, nx, ny, nz, org_x, org_y, org_z, h, h, h, -abs_iso, -1.0, None, None,
            neg_owner, ge, ge, ge, None, &mut state.ob,
        );
    } else if sign_mode < 0 {
        let neg_iso = if iso_raw < 0.0 { iso_raw } else { -abs_iso };
        extract_surfacenets_pass(
            &v_grid, nx, ny, nz, org_x, org_y, org_z, h, h, h, neg_iso, -1.0, None, None,
            neg_owner, ge, ge, ge, None, &mut state.ob,
        );
    } else {
        let pos_iso = if iso_raw > 0.0 { iso_raw } else { abs_iso };
        extract_surfacenets_pass(
            &v_grid, nx, ny, nz, org_x, org_y, org_z, h, h, h, pos_iso, 1.0, None, None,
            pos_owner, ge, ge, ge, None, &mut state.ob,
        );
    }

    finalize_surfacenets_mesh(state, false)
}

struct ShellOffsets {
    dx: Vec<i16>,
    dy: Vec<i16>,
    dz: Vec<i16>,
    min_d2: Vec<f64>,
}

fn build_shell_offsets(rc: usize, cell_h: f64) -> ShellOffsets {
    let rc_i = rc as isize;
    let side = 2 * rc + 1;
    let len = side * side * side;
    let mut items = Vec::with_capacity(len);
    let h2 = cell_h * cell_h;
    for dz in -rc_i..=rc_i {
        let mz = if dz == 0 { 0 } else { dz.abs() - 1 };
        for dy in -rc_i..=rc_i {
            let my = if dy == 0 { 0 } else { dy.abs() - 1 };
            for dx in -rc_i..=rc_i {
                let mx = if dx == 0 { 0 } else { dx.abs() - 1 };
                let min_d2 = ((mx * mx + my * my + mz * mz) as f64) * h2;
                let ctr_d2 = dx * dx + dy * dy + dz * dz;
                items.push((min_d2, ctr_d2, dx as i16, dy as i16, dz as i16));
            }
        }
    }
    items.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut dx = Vec::with_capacity(len);
    let mut dy = Vec::with_capacity(len);
    let mut dz = Vec::with_capacity(len);
    let mut min_d2 = Vec::with_capacity(len);
    for it in items {
        min_d2.push(it.0);
        dx.push(it.2);
        dy.push(it.3);
        dz.push(it.4);
    }
    ShellOffsets { dx, dy, dz, min_d2 }
}

#[inline(always)]
fn finalize_idw_vertex(
    vi: usize,
    k_found: usize,
    max_k: usize,
    top_idx: &[i32],
    top_d2: &[f64],
    eps: f64,
    power: f64,
    cloud_values: &[f32],
    mut nbr_idx: Option<&mut [i32]>,
    mut nbr_w: Option<&mut [f32]>,
) -> f32 {
    let mut w_sum = 0.0f64;
    let mut val_sum = 0.0f64;
    let base = vi * max_k;
    for k in 0..k_found {
        let idx = top_idx[k];
        let denom = top_d2[k] + eps;
        let w = if power == 2.0 {
            1.0 / denom
        } else {
            denom.powf(-0.5 * power)
        };
        if let (Some(ref mut ni), Some(ref mut nw)) = (nbr_idx.as_deref_mut(), nbr_w.as_deref_mut()) {
            ni[base + k] = idx;
            nw[base + k] = w as f32;
        }
        let v = cloud_values[idx as usize] as f64;
        if !v.is_finite() {
            continue;
        }
        w_sum += w;
        val_sum += w * v;
    }
    if w_sum > 0.0 {
        (val_sum / w_sum) as f32
    } else {
        f32::NAN
    }
}

#[no_mangle]
pub extern "C" fn project_points_idw_wasm(
    v_count: usize,
    scx: f64,
    scy: f64,
    scz: f64,
    n_cloud: usize,
    cutoff_in: f64,
    eps_in: f64,
    power_in: f64,
    max_k_in: usize,
    cell_size_in: f64,
    return_weights: u32,
) -> i32 {
    if v_count == 0 || n_cloud == 0 {
        return 0;
    }
    let state = unsafe { &mut STATE };
    let cloud_pos = &state.in_coords[..n_cloud * 3];
    let cloud_vals = &state.in_vals[..n_cloud];
    let surf_pos = &state.in_surf_pos[..v_count * 3];

    let h = if cell_size_in > 0.0 { cell_size_in } else { 4.0 };
    let inv = 1.0 / h;

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    let mut valid_count = 0usize;
    for i in 0..n_cloud {
        let o = i * 3;
        let x = cloud_pos[o] as f64;
        let y = cloud_pos[o + 1] as f64;
        let z = cloud_pos[o + 2] as f64;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            continue;
        }
        valid_count += 1;
        if x < min_x {
            min_x = x;
        }
        if x > max_x {
            max_x = x;
        }
        if y < min_y {
            min_y = y;
        }
        if y > max_y {
            max_y = y;
        }
        if z < min_z {
            min_z = z;
        }
        if z > max_z {
            max_z = z;
        }
    }
    if valid_count == 0 {
        return 0;
    }

    let ox = (min_x * inv).floor() * h;
    let oy = (min_y * inv).floor() * h;
    let oz = (min_z * inv).floor() * h;
    let gx = ((max_x - ox) * inv).floor() as usize + 1;
    let gy = ((max_y - oy) * inv).floor() as usize + 1;
    let gz = ((max_z - oz) * inv).floor() as usize + 1;
    let grid_n = gx.saturating_mul(gy).saturating_mul(gz);
    if grid_n == 0 || grid_n > 500_000 {
        return -1; // fallback to sparse JS spatial hash
    }

    let mut counts = vec![0i32; grid_n];
    let mut pt_cell = vec![-1i32; n_cloud];
    let gxy = gx * gy;
    let gx_i = gx as isize;
    let gy_i = gy as isize;
    let gz_i = gz as isize;

    for i in 0..n_cloud {
        let o = i * 3;
        let x = cloud_pos[o] as f64;
        let y = cloud_pos[o + 1] as f64;
        let z = cloud_pos[o + 2] as f64;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            continue;
        }
        let ix = (((x - ox) * inv).floor() as isize).clamp(0, gx_i - 1) as usize;
        let iy = (((y - oy) * inv).floor() as isize).clamp(0, gy_i - 1) as usize;
        let iz = (((z - oz) * inv).floor() as isize).clamp(0, gz_i - 1) as usize;
        let c = ix + gx * iy + iz * gxy;
        pt_cell[i] = c as i32;
        counts[c] += 1;
    }

    let mut cell_start = vec![0i32; grid_n + 1];
    let mut acc = 0i32;
    for c in 0..grid_n {
        let k = counts[c];
        cell_start[c] = acc;
        counts[c] = acc;
        acc += k;
    }
    cell_start[grid_n] = acc;

    let mut cell_pts = vec![0i32; valid_count];
    let mut cell_pos = vec![0.0f32; valid_count * 3];
    for i in 0..n_cloud {
        let c = pt_cell[i];
        if c < 0 {
            continue;
        }
        let cu = c as usize;
        let slot = counts[cu] as usize;
        counts[cu] += 1;
        cell_pts[slot] = i as i32;
        let o3 = i * 3;
        let s3 = slot * 3;
        cell_pos[s3] = cloud_pos[o3];
        cell_pos[s3 + 1] = cloud_pos[o3 + 1];
        cell_pos[s3 + 2] = cloud_pos[o3 + 2];
    }

    let cutoff = if cutoff_in > 0.0 { cutoff_in } else { 6.5 };
    let eps = if eps_in > 0.0 { eps_in } else { 0.25 };
    let power = if power_in > 0.0 { power_in } else { 2.0 };
    let max_k = if max_k_in > 0 { max_k_in } else { 12 };
    let max_search_r = cutoff * 2.0;

    let rc1 = (cutoff * inv).ceil() as usize;
    let rc2 = (max_search_r * inv).ceil() as usize;
    let sh1 = build_shell_offsets(rc1, h);
    let sh2_opt = if rc2 != rc1 {
        Some(build_shell_offsets(rc2, h))
    } else {
        None
    };
    let sh2 = sh2_opt.as_ref().unwrap_or(&sh1);

    state.out_idw_vals.resize(v_count, f32::NAN);
    let ret_w = return_weights != 0;
    if ret_w {
        state.out_nbr_idx.resize(v_count * max_k, -1);
        state.out_nbr_idx.fill(-1);
        state.out_nbr_w.resize(v_count * max_k, 0.0);
    }

    let mut top_idx = vec![0i32; max_k];
    let mut top_d2 = vec![0.0f64; max_k];

    let query_flat = |vx: f64,
                      vy: f64,
                      vz: f64,
                      rad: f64,
                      sh: &ShellOffsets,
                      top_idx: &mut [i32],
                      top_d2: &mut [f64]|
     -> usize {
        let mut cur_rad2 = rad * rad;
        let ci = ((vx - ox) * inv).floor() as isize;
        let cj = ((vy - oy) * inv).floor() as isize;
        let ck = ((vz - oz) * inv).floor() as isize;
        let s_len = sh.min_d2.len();
        let mut k_found = 0usize;
        let mut worst_d2 = -1.0f64;
        let mut worst_slot = 0usize;
        for m in 0..s_len {
            if k_found == max_k && sh.min_d2[m] > cur_rad2 + 1e-7 {
                break;
            }
            let ix = ci + (sh.dx[m] as isize);
            if ix < 0 || ix >= gx_i {
                continue;
            }
            let iy = cj + (sh.dy[m] as isize);
            if iy < 0 || iy >= gy_i {
                continue;
            }
            let iz = ck + (sh.dz[m] as isize);
            if iz < 0 || iz >= gz_i {
                continue;
            }
            let c = (ix as usize) + gx * (iy as usize) + (iz as usize) * gxy;
            let start = cell_start[c] as usize;
            let end = cell_start[c + 1] as usize;
            if start == end {
                continue;
            }
            let bx0 = ox + (ix as f64) * h;
            let by0 = oy + (iy as f64) * h;
            let bz0 = oz + (iz as f64) * h;
            let ex = if vx < bx0 {
                bx0 - vx
            } else if vx > bx0 + h {
                vx - bx0 - h
            } else {
                0.0
            };
            let ey = if vy < by0 {
                by0 - vy
            } else if vy > by0 + h {
                vy - by0 - h
            } else {
                0.0
            };
            let ez = if vz < bz0 {
                bz0 - vz
            } else if vz > bz0 + h {
                vz - bz0 - h
            } else {
                0.0
            };
            if ex * ex + ey * ey + ez * ez > cur_rad2 + 1e-7 {
                continue;
            }

            for p in start..end {
                let p3 = p * 3;
                let rx = (cell_pos[p3] as f64) - vx;
                let ry = (cell_pos[p3 + 1] as f64) - vy;
                let rz = (cell_pos[p3 + 2] as f64) - vz;
                let d2 = rx * rx + ry * ry + rz * rz;
                if d2 > cur_rad2 {
                    continue;
                }
                let orig_idx = cell_pts[p];
                if k_found < max_k {
                    top_idx[k_found] = orig_idx;
                    top_d2[k_found] = d2;
                    if d2 > worst_d2 {
                        worst_d2 = d2;
                        worst_slot = k_found;
                    }
                    k_found += 1;
                    if k_found == max_k {
                        cur_rad2 = worst_d2;
                    }
                } else if d2 < worst_d2 {
                    top_idx[worst_slot] = orig_idx;
                    top_d2[worst_slot] = d2;
                    worst_d2 = top_d2[0];
                    worst_slot = 0;
                    for q in 1..max_k {
                        if top_d2[q] > worst_d2 {
                            worst_d2 = top_d2[q];
                            worst_slot = q;
                        }
                    }
                    cur_rad2 = worst_d2;
                }
            }
        }
        k_found
    };

    let aabb_lo_x = min_x - max_search_r;
    let aabb_hi_x = max_x + max_search_r;
    let aabb_lo_y = min_y - max_search_r;
    let aabb_hi_y = max_y + max_search_r;
    let aabb_lo_z = min_z - max_search_r;
    let aabb_hi_z = max_z + max_search_r;

    for vi in 0..v_count {
        let v3 = vi * 3;
        let vx = (surf_pos[v3] as f64) + scx;
        let vy = (surf_pos[v3 + 1] as f64) + scy;
        let vz = (surf_pos[v3 + 2] as f64) + scz;
        if !vx.is_finite()
            || !vy.is_finite()
            || !vz.is_finite()
            || vx < aabb_lo_x
            || vx > aabb_hi_x
            || vy < aabb_lo_y
            || vy > aabb_hi_y
            || vz < aabb_lo_z
            || vz > aabb_hi_z
        {
            state.out_idw_vals[vi] = f32::NAN;
            continue;
        }
        let mut k_found = query_flat(vx, vy, vz, cutoff, &sh1, &mut top_idx, &mut top_d2);
        if k_found == 0 {
            k_found = query_flat(vx, vy, vz, max_search_r, sh2, &mut top_idx, &mut top_d2);
        }
        if k_found == 0 {
            state.out_idw_vals[vi] = f32::NAN;
            continue;
        }
        let (ni, nw) = if ret_w {
            (
                Some(state.out_nbr_idx.as_mut_slice()),
                Some(state.out_nbr_w.as_mut_slice()),
            )
        } else {
            (None, None)
        };
        state.out_idw_vals[vi] = finalize_idw_vertex(
            vi,
            k_found,
            max_k,
            &top_idx,
            &top_d2,
            eps,
            power,
            cloud_vals,
            ni,
            nw,
        );
    }

    1
}

#[no_mangle]
pub extern "C" fn apply_idw_weights_wasm(v_count: usize, max_k: usize) -> u32 {
    if v_count == 0 || max_k == 0 {
        return 0;
    }
    let state = unsafe { &mut STATE };
    if state.out_nbr_idx.len() < v_count * max_k || state.out_nbr_w.len() < v_count * max_k {
        return 0;
    }
    state.out_idw_vals.resize(v_count, f32::NAN);
    let cloud_vals = &state.in_vals;
    for vi in 0..v_count {
        let base = vi * max_k;
        let mut w_sum = 0.0f64;
        let mut val_sum = 0.0f64;
        for k in 0..max_k {
            let idx = state.out_nbr_idx[base + k];
            if idx < 0 {
                break;
            }
            let v = cloud_vals[idx as usize] as f64;
            if !v.is_finite() {
                continue;
            }
            let w = state.out_nbr_w[base + k] as f64;
            w_sum += w;
            val_sum += w * v;
        }
        state.out_idw_vals[vi] = if w_sum > 0.0 {
            (val_sum / w_sum) as f32
        } else {
            f32::NAN
        };
    }
    1
}
