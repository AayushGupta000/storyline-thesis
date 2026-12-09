/* SPDX-FileCopyrightText: 2024 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
 * SPDX-License-Identifier: CC0-1.0
 */

const { merge } = require('webpack-merge');
const common = require('./webpack.common.js');

module.exports = merge(common, {
    mode: 'development',
    devtool: 'inline-source-map',
    devServer: {
        client: {
            logging: 'info',
            overlay: true,
        },
        compress: true,
        open: true,
        static: './build',
        // crossing minimization backend (npm run serve)
        proxy: [{ context: ['/api'], target: 'http://127.0.0.1:8771' }],
    },
    stats: {
        errorDetails: true,
    },
});
