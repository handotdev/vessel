#pragma once
namespace deck {
// Keep the pickup in focus while the vinyl gets the full shutter interval.
// The centre of each exposure stays on the original camera trajectory.
F pickupTime(F t) {
  const int fps = framesPerSecond();
  const F center = round(t * fps) / fps;
  // The landscape shot sees the cartridge at the right edge from 0.5 s.
  // Limit travel to about one pixel across the exposure on approach and exit.
  const F fraction = center < 2. ? (Q ? .065 : .115)
                                 : mix(Q ? .13 : .24, .065, s(3.06, 3.21, center));
  return mix(t, mix(center, t, fraction), s(.28, .49, center));
}

// Make a signed distance field directly from the favicon curves. Store the
// subpixel distance to each edge instead of softening a binary stencil.
struct Die {
  static constexpr int width = 1024, N = 1152, band = 154;
  vector<float> field;
  vector<unsigned char> crosses;
  Pt start{}, pen{};

  void edge(Pt end) {
    Pt a = pen;
    pen = end;
    F dx = end.x - a.x, dy = end.y - a.y, len2 = dx * dx + dy * dy;
    if (len2 < 1e-14) return;
    // Both lobes are closed. Toggle inside/outside at each scanline crossing.
    for (int j = ceil(min(a.y, end.y)); j < max(a.y, end.y); ++j) {
      int i = ceil(a.x + dx * (j - a.y) / dy);
      if (i >= 0 && i < N && j >= 0 && j < N)
        crosses[j * N + i] ^= 1;
    }
    const int left = max(0, int(min(a.x, end.x)) - band);
    const int right = min(N - 1, int(max(a.x, end.x)) + band);
    const int top = max(0, int(min(a.y, end.y)) - band);
    const int bottom = min(N - 1, int(max(a.y, end.y)) + band);
    for (int j = top; j <= bottom; ++j) {
      for (int i = left; i <= right; ++i) {
        F u = i - a.x, v = j - a.y;
        F t = sat((u * dx + v * dy) / len2);
        float d2 = sq(u - t * dx) + sq(v - t * dy);
        auto &nearest = field[j * N + i];
        nearest = min(nearest, d2);
      }
    }
  }
  void trace(const CGPathElement &element) {
    auto *p = element.points;
    switch (element.type) {
    case kCGPathElementMoveToPoint: start = pen = p[0]; break;
    case kCGPathElementAddLineToPoint: edge(p[0]); break;
    case kCGPathElementCloseSubpath: edge(start); break;
    case kCGPathElementAddQuadCurveToPoint:
    case kCGPathElementAddCurveToPoint: {
      Pt a = pen, b = p[0], c = p[1];
      bool cubic = element.type == kCGPathElementAddCurveToPoint;
      Pt d = cubic ? p[2] : c;
      for (int n = 1; n <= 48; n++) {
        F t = n / 48., u = 1. - t;
        auto curve = [&](F x, F y, F z, F w) {
          if (!cubic) return u * u * x + 2 * u * t * y + t * t * z;
          return u * u * u * x + 3 * u * t * (u * y + t * z) + t * t * t * w;
        };
        edge({curve(a.x, b.x, c.x, d.x), curve(a.y, b.y, c.y, d.y)});
      }
      break;
    }
    }
  }
  Die() : field(N * N, band * band), crosses(N * N) {
    auto bounds = CGPathGetPathBoundingBox(logo);
    F scale = width / bounds.size.width;
    auto m = CGAffineTransformMake(scale, 0, 0, scale, N / 2 - CGRectGetMidX(bounds) * scale,
                                  N / 2 - CGRectGetMidY(bounds) * scale);
    auto path = CGPathCreateCopyByTransformingPath(logo, &m);
    CGPathApply(path, this, [](void *ctx, const CGPathElement *p) {
      static_cast<Die *>(ctx)->trace(*p);
    });
    CGPathRelease(path);
    for (int j = 0; j < N; ++j) {
      bool inside = false;
      for (int i = 0; i < N; ++i) {
        int k = j * N + i;
        inside ^= crosses[k];
        field[k] = (inside ? 1.f : -1.f) * sqrtf(field[k]) / width;
      }
    }
    crosses.clear();
    crosses.shrink_to_fit();
  }
  float at(float x, float y) const {
    x = x * width + N / 2;
    y = y * width + N / 2;
    int i = int(x), j = int(y);
    if (x < 0 || y < 0 || i >= N - 1 || j >= N - 1) return -.1f;
    int k = i + j * N;
    return mix(mix(field[k], field[k + 1], x - i), mix(field[k + N], field[k + N + 1], x - i), y - j);
  }
};

// Machine the same red enamel in both views. A narrow top edge, an angled
// wall and its contact shadow have separate widths in screen pixels.
void recess(U *pixels, Pt center, F sw, F sh, F shear, F turn, F sweep) {
  if (center.x < -.65 * sw || center.x > W + .65 * sw ||
      center.y < -.65 * sh || center.y > H + .65 * sh) return;
  static const Die die;
  F scale = sqrt(sw * sh), far = 1. - s(24., 68., scale);
  F wall = max(.72, scale * .022);
  F delta = .004;
  F sx = .019 - .004 * turn, sy = .034;
  F shadowSoftness = max(.31, .005 * scale);
  F ex = .58 * sw + 1., ey = .58 * (sh + abs(shear) * sw) + 1.;
  for (int j = max(0, int(center.y - ey)); j < min(H, int(center.y + ey + 1)); ++j) {
    for (int i = max(0, int(center.x - ex)); i < min(W, int(center.x + ex + 1)); ++i) {
      F x = (i + .5 - center.x) / sw, y = (j + .5 - center.y) / sh - shear * x;
      F z = die.at(x, y) * scale;
      if (z <= -min(1.21, .146 * scale)) continue;
      U &dst = pixels[j * W + i];
      F r = (dst >> 16) & 255, green = (dst >> 8) & 255, b = dst & 255;
      F glint = g((x - .28 * y - sweep) / .17);
      F light = 0, spec = 0;
      // Integrate the outline over this pixel, leaving the flat lacquer alone.
      int n = z < wall + 3 ? (far > .5 ? 5 : 3) : 1;
      for (int jj = 0; jj < n; ++jj) {
        for (int ii = 0; ii < n; ++ii) {
          F px = x + ((ii + .5) / n - .5) / sw;
          F py = y + ((jj + .5) / n - .5) / sh - shear * (px - x);
          F d = die.at(px, py) * scale;
          if (d < -min(.52, .146 * scale)) { light += 1.; continue; }
          F shadow = 1. - s(-shadowSoftness, shadowSoftness, scale * die.at(px - sx, py - sy));
          F floor = (.69 + .10 * glint + .037 * turn + .090 * py - .205 * far) *
                    (1. - .50 * shadow);
          if (d > wall + 1.8) { light += floor; continue; }
          F dx = die.at(px + delta, py) - die.at(px - delta, py);
          F dy = die.at(px, py + delta) - die.at(px, py - delta);
          F key = ((-.49 + .20 * turn) * dx - .87 * dy) / (hypot(dx, dy) + 1e-7);
          F side = s(-.21, .81, key);
          F bright = s(.55, .94, key);
          F wallShade = .19 + .975 * side + .10 * key;
          F rim = (1. - s(-.13, .25, d)) * s(-.52, -.21, d);
          F cut = s(-.17, .19, d);
          F foot = s(wall - .18, wall + .22, d);
          F occlusion = (.52 - .38 * far) * g((d - wall - .34) / (.40 + .04 * far));
          F wallLight = (10 * side + (41 + 58 * glint + 20 * far) * bright) *
                        (1. - .60 * s(.26, .95, d / wall));
          light += mix(mix(1., wallShade, cut), floor * (1. - occlusion), foot);
          spec += (19. - 12. * key) * rim + wallLight * cut * (1. - foot);
        }
      }
      light /= n * n;
      spec /= n * n;
      dst = 0xff000000 | rgb(12.5 + (r - 12) * light + spec, .5 + green * light + .60 * spec,
                             .5 + b * (.32 + .68 * light) + .55 * spec);
    }
  }
}
void engrave(Pixels &pixels, const Lens &lens) {
  F si = sin(lens.turn);
  F sweep = .856 - 1.05 * s(-.48, .90, lens.t) - .48 * s(.77, 1.37, lens.t) + .17 * si;
  F w = lens.sign;
  recess(pixels.data(), lens.stamp(), (1.054 - .4 * si * si) * w, 1.036 * w, .13 * si, si, sweep);
}
} // namespace deck
